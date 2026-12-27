/**
 * Las llaves con que un agente actúa por una persona en un espacio (F2b, tarea 2, ADR 0259): crear,
 * listar, revocar y, en cada llamada, leer quién llama.
 *
 * - La llave se muestra una sola vez, al crearla. En la base queda su huella y sus últimas cuatro
 *   letras: quien lea la base no puede usarla.
 * - `readAgentCaller` lee la llave y al miembro juntos, en cada llamada y sin memoria: lo revocado,
 *   lo vencido y el permiso quitado cortan la siguiente. Nada de lo que devuelve se guarda.
 * - Los permisos no se copian en la llave: son los que la persona tiene en ese momento. El ámbito
 *   solo recorta.
 * - Todas las horas las pone y las compara la base.
 * - Cada cambio deja su fila de auditoría en la misma transacción, sin la llave ni su huella.
 */
import { createHash, randomBytes } from "node:crypto";
import { hasControlCharacters } from "@mixto/connectors";
import {
  type Actor,
  AGENT_KEY_PREFIX,
  AppError,
  actorFromMember,
  assertCan,
  can,
  isUuid,
} from "@mixto/core";
import {
  AGENT_GRANT_NAME_MAX_LENGTH,
  agentGrant,
  type Database,
  type DatabaseExecutor,
  findActor,
  member,
  recordAudit,
  user,
  workspace,
} from "@mixto/db";
import { TOOL_SCOPES, type ToolCaller, type ToolScope } from "@mixto/tools";
import { and, asc, count, desc, eq, isNull, sql } from "drizzle-orm";
import { identifiedRecently, type SessionRef } from "./account";

export const AGENT_KEY_DEFAULT_DAYS = 90;
export const AGENT_KEY_MAX_DAYS = 365;
/** Llaves vigentes de una persona en un espacio. */
export const AGENT_KEY_MAX_ACTIVE = 20;

/** Tras el comienzo fijo (`AGENT_KEY_PREFIX`), que deja reconocer una llave perdida en un archivo. */
const KEY_BYTES = 32;
const KEY_PATTERN = new RegExp(`^${AGENT_KEY_PREFIX}[A-Za-z0-9_-]{43}$`);
const ENDING_LENGTH = 4;
/** Cada cuánto se vuelve a anotar el último uso: sin esto, cada llamada escribiría una fila. */
const LAST_USED_EVERY_SECONDS = 60;

const hashKey = (key: string): string => createHash("sha256").update(key, "utf8").digest("hex");

/** Vigente, dicho por la base con la hora en que mira la fila. */
const isLive = sql<boolean>`(${agentGrant.revokedAt} is null and ${agentGrant.expiresAt} > clock_timestamp())`;

export type AgentGrantStatus = "active" | "expired" | "revoked";

export interface AgentGrantRow {
  id: string;
  userId: string;
  name: string;
  scope: ToolScope;
  /** Las últimas letras de la llave. */
  ending: string;
  status: AgentGrantStatus;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

const rowColumns = {
  id: agentGrant.id,
  userId: agentGrant.userId,
  name: agentGrant.name,
  scope: agentGrant.scope,
  ending: agentGrant.secretEnding,
  status: sql<AgentGrantStatus>`case
    when ${agentGrant.revokedAt} is not null then 'revoked'
    when ${agentGrant.expiresAt} <= clock_timestamp() then 'expired'
    else 'active' end`,
  createdAt: agentGrant.createdAt,
  expiresAt: agentGrant.expiresAt,
  lastUsedAt: agentGrant.lastUsedAt,
  revokedAt: agentGrant.revokedAt,
};

const invalid = (field: string, message: string): AppError =>
  new AppError("validation_failed", message, { details: { field } });

function cleanName(name: string): string {
  const clean = name.trim();
  if (clean === "" || clean.length > AGENT_GRANT_NAME_MAX_LENGTH || hasControlCharacters(clean)) {
    throw invalid("name", `The name must have 1 to ${AGENT_GRANT_NAME_MAX_LENGTH} characters`);
  }
  return clean;
}

export interface CreateAgentKeyInput {
  workspaceId: string;
  /** La sesión que pide, tal como la trajo la petición (`getPresentedSession`). */
  session: Omit<SessionRef, "userId">;
  name: string;
  scope: ToolScope;
  /** Días hasta que vence. Por defecto, `AGENT_KEY_DEFAULT_DAYS`. */
  expiresInDays?: number;
}

export interface CreatedAgentKey {
  /** La llave entera. No se guarda ni se vuelve a mostrar. */
  key: string;
  grant: AgentGrantRow;
}

/**
 * Crea una llave propia. Nadie crea una para otra persona.
 *
 * Pide que la sesión se haya vuelto a identificar hace poco (ADR 0117): la llave vive más que la
 * sesión, y sin esto una cookie copiada se convertiría en un acceso de meses.
 *
 * Corre con la fila de miembro tomada con candado: dos creaciones a la vez no pasan del tope, y una
 * que corre a la vez que quitar a la persona o que revocar todo queda antes o después, nunca al medio.
 */
export async function createAgentKey(
  db: Database,
  actor: Actor,
  input: CreateAgentKeyInput,
): Promise<CreatedAgentKey> {
  const { workspaceId } = input;
  const name = cleanName(input.name);
  if (!TOOL_SCOPES.includes(input.scope)) throw invalid("scope", "Unknown scope");
  const days = input.expiresInDays ?? AGENT_KEY_DEFAULT_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > AGENT_KEY_MAX_DAYS) {
    throw invalid("expiresInDays", `A key lasts from 1 to ${AGENT_KEY_MAX_DAYS} days`);
  }
  // Un identificador mal formado no es de ningún espacio: se responde como en uno ajeno.
  if (!isUuid(workspaceId)) assertCan(null, "agent.use", { type: "workspace", workspaceId });
  return db.transaction(async (tx) => {
    const own = and(eq(member.workspaceId, workspaceId), eq(member.userId, actor.userId));
    await tx.select({ id: member.id }).from(member).where(own).for("update");
    const current = await findActor(tx, { userId: actor.userId, workspaceId });
    assertCan(current, "agent.use", { type: "workspace", workspaceId });
    if (!(await identifiedRecently(tx, { ...input.session, userId: actor.userId }))) {
      throw new AppError("forbidden", "Confirm who you are before creating a key", {
        details: { reason: "identifyFirst" },
      });
    }
    const [active] = await tx
      .select({ n: count() })
      .from(agentGrant)
      .where(
        and(eq(agentGrant.workspaceId, workspaceId), eq(agentGrant.userId, actor.userId), isLive),
      );
    if ((active?.n ?? 0) >= AGENT_KEY_MAX_ACTIVE) {
      throw new AppError("conflict", "Too many active keys. Revoke one first", {
        details: { reason: "tooManyKeys", max: AGENT_KEY_MAX_ACTIVE },
      });
    }
    const key = AGENT_KEY_PREFIX + randomBytes(KEY_BYTES).toString("base64url");
    const [grant] = await tx
      .insert(agentGrant)
      .values({
        workspaceId,
        userId: actor.userId,
        name,
        scope: input.scope,
        secretHash: hashKey(key),
        secretEnding: key.slice(-ENDING_LENGTH),
        expiresAt: sql`now() + make_interval(hours => ${days * 24})`,
      })
      .returning(rowColumns);
    if (!grant) throw new AppError("internal", "Key not created");
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.userId,
      action: "agent_grant.created",
      entityType: "agent_grant",
      entityId: grant.id,
      before: null,
      after: { userId: grant.userId, name, scope: grant.scope, expiresAt: grant.expiresAt },
    });
    return { key, grant };
  });
}

/** Las llaves de quien pregunta en ese espacio, de la más nueva a la más antigua. */
export async function listOwnAgentGrants(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<AgentGrantRow[]> {
  if (!isUuid(workspaceId)) return [];
  return db
    .select(rowColumns)
    .from(agentGrant)
    .where(and(eq(agentGrant.workspaceId, workspaceId), eq(agentGrant.userId, actor.userId)))
    .orderBy(desc(agentGrant.createdAt), desc(agentGrant.id));
}

export interface WorkspaceAgentGrantRow extends AgentGrantRow {
  userName: string;
  userEmail: string;
}

/** Las llaves de todas las personas del espacio. Pide `agent.configure`. */
export async function listWorkspaceAgentGrants(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
): Promise<WorkspaceAgentGrantRow[]> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId });
  return db
    .select({ ...rowColumns, userName: user.name, userEmail: user.email })
    .from(agentGrant)
    .innerJoin(user, eq(user.id, agentGrant.userId))
    .where(eq(agentGrant.workspaceId, workspaceId))
    .orderBy(desc(agentGrant.createdAt), desc(agentGrant.id));
}

/**
 * Revoca una llave. Puede su dueña, aunque ya no pueda usar el agente, y quien configura el agente
 * del espacio. A los demás se les responde igual que si no existiera. No pide volver a
 * identificarse: cortar un acceso tiene que ser rápido, y lo que se corta se puede volver a crear.
 *
 * Repetirla no cambia nada: la hora y el autor siguen siendo los de la primera vez.
 */
export async function revokeAgentGrant(
  db: Database,
  actor: Actor,
  input: { workspaceId: string; grantId: string },
): Promise<AgentGrantRow> {
  const { workspaceId, grantId } = input;
  const missing = () => new AppError("not_found", "Key not found");
  if (!isUuid(workspaceId) || !isUuid(grantId)) throw missing();
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select(rowColumns)
      .from(agentGrant)
      .where(and(eq(agentGrant.id, grantId), eq(agentGrant.workspaceId, workspaceId)))
      .for("update");
    const current = await findActor(tx, { userId: actor.userId, workspaceId });
    const allowed =
      current !== null &&
      (before?.userId === current.userId ||
        can(current, "agent.configure", { type: "workspace", workspaceId }));
    if (!before || !allowed) throw missing();
    if (before.revokedAt) return before;
    const [after] = await tx
      .update(agentGrant)
      .set({ revokedAt: sql`clock_timestamp()`, revokedBy: actor.userId })
      .where(eq(agentGrant.id, grantId))
      .returning(rowColumns);
    if (!after) throw missing();
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.userId,
      action: "agent_grant.revoked",
      entityType: "agent_grant",
      entityId: grantId,
      before: { userId: before.userId, name: before.name, scope: before.scope },
      after: null,
    });
    return after;
  });
}

/**
 * Revoca de una vez todas las llaves vigentes del espacio y dice cuántas eran. Pide
 * `agent.configure`. Toma antes las filas de miembros, igual que cambiar un rol (`lockMembers`):
 * una llave que se está creando a la vez queda escrita antes, y entonces también se revoca, o
 * espera a que esto termine.
 */
export async function revokeAllAgentGrants(
  db: Database,
  actor: Actor,
  workspaceId: string,
): Promise<number> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId });
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select 1 from ${member} where ${member.workspaceId} = ${workspaceId} for update`,
    );
    const current = await findActor(tx, { userId: actor.userId, workspaceId });
    assertCan(current, "agent.configure", { type: "workspace", workspaceId });
    // En el orden de su identificador, para que dos a la vez vayan en fila y no se traben.
    const revoked = await tx
      .select({ id: agentGrant.id, userId: agentGrant.userId, name: agentGrant.name })
      .from(agentGrant)
      .where(and(eq(agentGrant.workspaceId, workspaceId), isLive))
      .orderBy(asc(agentGrant.id))
      .for("update");
    if (revoked.length > 0) {
      await tx
        .update(agentGrant)
        .set({ revokedAt: sql`clock_timestamp()`, revokedBy: actor.userId })
        .where(and(eq(agentGrant.workspaceId, workspaceId), isLive));
    }
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.userId,
      action: "agent_grant.all_revoked",
      entityType: "workspace",
      entityId: workspaceId,
      // Cuáles y de quién: la limpieza borra las filas a los 30 días.
      before: { keys: revoked },
      after: { revoked: revoked.length },
    });
    return revoked.length;
  });
}

/**
 * Quién llama con esta llave, leído ahora. Es el `caller()` de `runTool` (ADR 0258): va en cada
 * llamada, y su resultado no se guarda para la siguiente.
 *
 * La llave, el miembro y el espacio se leen en una sola instrucción. Todo lo que no vale (mal
 * escrita, desconocida, vencida, revocada, persona fuera del espacio, espacio borrado) lanza el
 * mismo error: quien prueba llaves no se entera de cuál existió.
 *
 * No mira permisos: eso lo hace `runTool`, con el actor que sale de aquí.
 */
export async function readAgentCaller(
  db: DatabaseExecutor,
  key: string | null | undefined,
): Promise<ToolCaller> {
  const rejected = () => new AppError("unauthenticated", "The key is not valid");
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) throw rejected();
  const [found] = await db
    .select({
      id: agentGrant.id,
      scope: agentGrant.scope,
      userId: member.userId,
      workspaceId: member.workspaceId,
      role: member.role,
      noteUse: sql<boolean>`coalesce(${agentGrant.lastUsedAt} < clock_timestamp() - make_interval(secs => ${LAST_USED_EVERY_SECONDS}), true)`,
    })
    .from(agentGrant)
    .innerJoin(
      member,
      and(eq(member.workspaceId, agentGrant.workspaceId), eq(member.userId, agentGrant.userId)),
    )
    .innerJoin(workspace, eq(workspace.id, agentGrant.workspaceId))
    .where(and(eq(agentGrant.secretHash, hashKey(key)), isLive, isNull(workspace.deletedAt)));
  if (!found) throw rejected();
  if (found.noteUse) {
    // Si la están revocando, espera; al volver ya no está vigente y no se anota: tampoco pasa.
    const noted = await db
      .update(agentGrant)
      .set({ lastUsedAt: sql`clock_timestamp()` })
      .where(and(eq(agentGrant.id, found.id), isLive))
      .returning({ id: agentGrant.id });
    if (noted.length === 0) throw rejected();
  }
  const { userId, workspaceId, role } = found;
  return {
    actor: actorFromMember({ userId, workspaceId, role }),
    scope: found.scope,
    grantId: found.id,
  };
}

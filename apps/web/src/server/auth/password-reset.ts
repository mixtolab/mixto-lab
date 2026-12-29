/**
 * Recuperar la contraseña. Hay dos caminos y los dos terminan en el mismo enlace, que sirve una
 * sola vez y vence a los 30 minutos:
 *
 * - Con correo configurado, la persona pide el enlace en la pantalla de entrada y le llega por
 *   correo. La respuesta es la misma exista o no la cuenta, y tarda lo mismo: buscar la cuenta,
 *   crear el enlace y mandar el correo ocurre después de responder.
 * - Sin correo, un administrador genera el enlace desde Miembros y lo entrega por su cuenta.
 * - Cuando nadie puede generarlo desde la pantalla (la única propietaria sin correo, o quien
 *   perdió su casilla), quien opera la instalación lo genera con el comando de consola.
 *
 * En la base se guarda solo el hash del token. Cada persona tiene a lo más un enlace: pedir otro
 * reemplaza al anterior. Al usarlo cambia la contraseña, se borra el enlace y se cierran todas
 * las sesiones de la persona, en una sola transacción. Cada paso deja su fila de auditoría en
 * los espacios de la persona; en las filas nunca va el token ni su hash.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  type Actor,
  AppError,
  type DenyReason,
  decide,
  decideMemberChange,
  type Logger,
  type MemberRef,
} from "@mixto/core";
import {
  account,
  clearAttempts,
  countAttempt,
  type Database,
  type DatabaseExecutor,
  findActorsOfUser,
  member,
  type PasswordResetOrigin,
  passwordReset,
  recordAudit,
  releaseAttempt,
  type ThrottleState,
  user,
  workspace,
} from "@mixto/db";
import { and, asc, eq, exists, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { oneAtATime } from "./one-at-a-time";
import { hashPassword } from "./password-hash";
import { RESET_PASSWORD_PATH } from "./paths";
import {
  normalizeEmail,
  PASSWORD_RESET_TTL_MS,
  RESET_REQUEST_ADDRESS_THROTTLE,
  RESET_REQUEST_EMAIL_THROTTLE,
} from "./policy";
import { emailKey } from "./throttle";
import { assertPasswordAllowed, CREDENTIAL_PROVIDER, closeSessions } from "./users";

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** 32 bytes al azar: nadie adivina un enlace probando. */
function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** La dirección completa del enlace. Sale de la configuración, nunca de la petición. */
export function resetLink(appUrl: string, token: string): string {
  return new URL(`${RESET_PASSWORD_PATH}/${token}`, appUrl).toString();
}

/** Claves de la cuenta de pedidos. Van aparte de las de la entrada: no se mezclan. */
export function resetRequestEmailKey(email: string): string {
  return `pr:${emailKey(email)}`;
}

export function resetRequestAddressKey(address: string): string {
  return `pr:a:${address}`;
}

export interface Membership {
  userId: string;
  workspaceId: string;
  role: string;
  locale: string;
}

/**
 * Los espacios vigentes de una persona, del más antiguo al más nuevo. Lo que le pasa a su cuenta
 * deja su fila de auditoría en cada uno.
 */
export async function membershipsOf(db: DatabaseExecutor, userId: string): Promise<Membership[]> {
  return db
    .select({
      userId: member.userId,
      workspaceId: member.workspaceId,
      role: member.role,
      locale: workspace.locale,
    })
    .from(member)
    .innerJoin(workspace, eq(workspace.id, member.workspaceId))
    .where(and(eq(member.userId, userId), isNull(workspace.deletedAt)))
    .orderBy(asc(member.createdAt), asc(member.id));
}

/** Deja el enlace nuevo de la persona en lugar del que tuviera. Devuelve el token, que no se guarda. */
async function replaceReset(
  tx: DatabaseExecutor,
  values: {
    userId: string;
    origin: PasswordResetOrigin;
    createdBy: string | null;
    workspaceId: string | null;
    expiresAt: Date;
  },
): Promise<string> {
  const token = newToken();
  const row = { ...values, tokenHash: hashToken(token) };
  await tx
    .insert(passwordReset)
    .values(row)
    .onConflictDoUpdate({
      target: passwordReset.userId,
      set: { ...row, createdAt: sql`now()` },
    });
  return token;
}

// ── Camino con correo ──────────────────────────────────────────────────────────────────

export interface ResetMail {
  to: string;
  name: string;
  /** Idioma de la cuenta o, si no eligió, el de su primer espacio. */
  locale: string | null;
  link: string;
  expiresAt: Date;
}

export interface ResetRequestDeps {
  db: Database;
  logger: Logger;
  /** Dirección pública de la app, de la configuración. */
  appUrl: string;
  /** Manda el correo con el enlace. Nulo: la instalación no tiene correo. */
  sendResetMail: ((mail: ResetMail) => Promise<void>) | null;
  now?: () => Date;
}

export type ResetRequestResult =
  /** La instalación no manda correo: este camino no existe. */
  | { status: "unavailable" }
  | { status: "blocked"; retryAfterSeconds: number }
  /**
   * Pedido recibido. `deliver` hace el resto (buscar la cuenta, crear el enlace, mandar el
   * correo) y nunca lanza. Quien llama lo corre después de responder, para que la respuesta
   * tarde lo mismo exista o no la cuenta.
   */
  | { status: "accepted"; deliver: () => Promise<void> };

const retryAfter = (state: ThrottleState & { blocked: true }, now: Date): number =>
  Math.max(1, Math.ceil((state.until.getTime() - now.getTime()) / 1000));

/**
 * Recibe un pedido de recuperación. Cuenta el pedido contra el tope del correo y el de la
 * dirección de origen antes de mirar si la cuenta existe: el tope se aplica igual a un correo
 * sin cuenta, así que tampoco delata nada.
 */
export async function requestPasswordReset(
  deps: ResetRequestDeps,
  input: { email: string; address: string | null },
): Promise<ResetRequestResult> {
  const { db, logger, sendResetMail } = deps;
  if (!sendResetMail) return { status: "unavailable" };
  const now = deps.now?.() ?? new Date();
  const email = normalizeEmail(input.email);

  if (input.address) {
    const key = resetRequestAddressKey(input.address);
    const state = await countAttempt(db, key, RESET_REQUEST_ADDRESS_THROTTLE, now);
    if (state.blocked) {
      logger.warn("auth.password_reset.blocked", { by: "address", until: state.until });
      return { status: "blocked", retryAfterSeconds: retryAfter(state, now) };
    }
  }
  const state = await countAttempt(
    db,
    resetRequestEmailKey(email),
    RESET_REQUEST_EMAIL_THROTTLE,
    now,
  );
  if (state.blocked) {
    // A la dirección no se le carga un pedido que no llegó a hacerse.
    if (input.address) {
      await releaseAttempt(
        db,
        resetRequestAddressKey(input.address),
        RESET_REQUEST_ADDRESS_THROTTLE,
      );
    }
    logger.warn("auth.password_reset.blocked", { by: "email", until: state.until });
    return { status: "blocked", retryAfterSeconds: retryAfter(state, now) };
  }

  const deliver = async () => {
    try {
      await deliverResetMail({ ...deps, sendResetMail }, { email, address: input.address, now });
    } catch (error) {
      // El correo no salió o la base falló. Lo sabe quien opera; a quien pidió no se le dice,
      // porque solo le pasaría a un correo con cuenta.
      logger.error("auth.password_reset.delivery_failed", { error });
    }
  };
  return { status: "accepted", deliver };
}

async function deliverResetMail(
  deps: ResetRequestDeps & { sendResetMail: (mail: ResetMail) => Promise<void> },
  input: { email: string; address: string | null; now: Date },
): Promise<void> {
  const { db, logger } = deps;
  const expiresAt = new Date(input.now.getTime() + PASSWORD_RESET_TTL_MS);
  const created = await db.transaction(async (tx) => {
    const [found] = await tx
      .select({ id: user.id, email: user.email, name: user.name, locale: user.locale })
      .from(user)
      .where(eq(user.email, input.email));
    if (!found) return null;
    const memberships = await membershipsOf(tx, found.id);
    const token = await replaceReset(tx, {
      userId: found.id,
      origin: "email",
      createdBy: null,
      workspaceId: null,
      expiresAt,
    });
    // No se sabe quién lo pidió: la fila va sin autor. Dice de quién es la cuenta.
    for (const m of memberships) {
      await recordAudit(tx, {
        workspaceId: m.workspaceId,
        actorId: null,
        action: "password_reset.requested",
        entityType: "user",
        entityId: found.id,
        before: null,
        after: { email: found.email, origin: "email", expiresAt },
        ip: input.address,
      });
    }
    return { found, token, locale: found.locale ?? memberships[0]?.locale ?? null };
  });
  if (!created) {
    logger.debug("auth.password_reset.no_account");
    return;
  }
  await deps.sendResetMail({
    to: created.found.email,
    name: created.found.name,
    locale: created.locale,
    link: resetLink(deps.appUrl, created.token),
    expiresAt,
  });
  logger.info("auth.password_reset.mail_sent", { userId: created.found.id });
}

// ── Camino sin correo: lo genera un administrador ──────────────────────────────────────

/** Motivo propio de este camino: la persona también está en un espacio que el actor no administra. */
export const OTHER_WORKSPACE_REASON = "member_of_other_workspace";
/** La instalación tiene correo: la persona pide su enlace sola y este camino queda cerrado. */
export const MAIL_CONFIGURED_REASON = "mail_configured";
/**
 * La persona puede entrar con el proveedor de identidad, sin la contraseña. No le hace falta el
 * enlace y, sobre todo, no notaría que alguien más le cambió la contraseña: seguiría entrando
 * como siempre mientras otra persona guarda una contraseña de su cuenta.
 */
export const PROVIDER_SIGN_IN_REASON = "signs_in_with_provider";

/** Lo que la instalación tiene configurado y cambia las reglas del enlace de un administrador. */
export interface ResetSetup {
  /** La instalación ofrece entrar con un proveedor de identidad. */
  providerConfigured: boolean;
}

/** Sin decir nada se supone lo más estricto: que hay proveedor. */
const STRICT_SETUP: ResetSetup = { providerConfigured: true };

type ResetAccessDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason: DenyReason | typeof OTHER_WORKSPACE_REASON | typeof PROVIDER_SIGN_IN_REASON;
    };

/**
 * ¿Puede esta persona reponerle el acceso a esta otra? Tiene que poder en el espacio desde el
 * que lo pide y, además, en todos los demás espacios de la otra persona. La cuenta es una sola
 * para toda la instalación: quien elige su contraseña entra a todos sus espacios. Sin esta
 * regla, administrar un espacio serviría para entrar a otro.
 *
 * Recibe los hechos ya leídos: los actores de quien pide y los de la otra persona, uno por
 * espacio. Devuelve nulo si la otra persona no es miembro del espacio desde el que se pide.
 */
function decideResetAccess(
  workspaceId: string,
  actorActors: readonly Actor[],
  targetActors: readonly MemberRef[],
): ResetAccessDecision | null {
  const actorIn = (id: string) => actorActors.find((a) => a.workspaceId === id);
  // Primero el permiso: quien no administra miembros recibe "sin permiso", no una pista de
  // quién es miembro.
  const base = decide(actorIn(workspaceId), "member.manage", { type: "workspace", workspaceId });
  if (!base.allowed) return base;
  const here = targetActors.find((t) => t.workspaceId === workspaceId);
  if (!here) return null;
  const first = decideMemberChange(actorIn(workspaceId), workspaceId, {
    kind: "resetAccess",
    target: here,
  });
  if (!first.allowed) return first;
  for (const target of targetActors) {
    if (target.workspaceId === workspaceId) continue;
    const decision = decideMemberChange(actorIn(target.workspaceId), target.workspaceId, {
      kind: "resetAccess",
      target,
    });
    if (!decision.allowed) return { allowed: false, reason: OTHER_WORKSPACE_REASON };
  }
  return { allowed: true };
}

/**
 * De estas personas, cuáles pueden entrar con el proveedor de identidad sin saber su contraseña:
 * las que ya tienen una identidad enlazada y las que tienen el correo comprobado (a esas el
 * proveedor las enlaza sin pedir la contraseña, ADR 0015). Sin proveedor configurado, nadie.
 */
async function usersWithProviderSignIn(
  db: DatabaseExecutor,
  userIds: readonly string[],
  setup: ResetSetup,
): Promise<Set<string>> {
  if (!setup.providerConfigured || userIds.length === 0) return new Set();
  const rows = await db
    .select({ id: user.id })
    .from(user)
    .where(
      and(
        inArray(user.id, [...userIds]),
        or(
          eq(user.emailVerified, true),
          exists(
            db
              .select({ id: account.id })
              .from(account)
              .where(and(eq(account.userId, user.id), ne(account.providerId, CREDENTIAL_PROVIDER))),
          ),
        ),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/** Lee los hechos y decide. Nulo: la otra persona no es miembro de ese espacio. */
async function readResetAccess(
  db: DatabaseExecutor,
  input: { actorUserId: string; workspaceId: string; targetUserId: string },
  setup: ResetSetup,
): Promise<ResetAccessDecision | null> {
  const actorActors = await findActorsOfUser(db, input.actorUserId);
  const targetActors = await findActorsOfUser(db, input.targetUserId);
  const decision = decideResetAccess(input.workspaceId, actorActors, targetActors);
  if (!decision?.allowed) return decision;
  const withProvider = await usersWithProviderSignIn(db, [input.targetUserId], setup);
  if (withProvider.has(input.targetUserId)) {
    return { allowed: false, reason: PROVIDER_SIGN_IN_REASON };
  }
  return decision;
}

/**
 * De estas personas de un espacio, a cuáles puede este actor generarles un enlace. Es para que
 * la pantalla muestre el botón solo donde sirve; la acción vuelve a decidir en el servidor.
 */
export async function listResettableMembers(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  userIds: readonly string[],
  setup: ResetSetup,
): Promise<Set<string>> {
  const allowed = new Set<string>();
  if (userIds.length === 0) return allowed;
  const actorActors = await findActorsOfUser(db, actor.userId);
  const withProvider = await usersWithProviderSignIn(db, userIds, setup);
  const rows = await db
    .select({ userId: member.userId, workspaceId: member.workspaceId, role: member.role })
    .from(member)
    .innerJoin(workspace, eq(workspace.id, member.workspaceId))
    .where(and(inArray(member.userId, [...userIds]), isNull(workspace.deletedAt)));
  for (const userId of userIds) {
    if (withProvider.has(userId)) continue;
    const targetActors = rows.filter((row) => row.userId === userId);
    if (decideResetAccess(workspaceId, actorActors, targetActors)?.allowed) allowed.add(userId);
  }
  return allowed;
}

export interface CreatedResetLink {
  /** El token va solo en el enlace; no se guarda ni se vuelve a mostrar. */
  token: string;
  email: string;
  name: string;
  expiresAt: Date;
}

export interface OperatorResetLink extends CreatedResetLink {
  userId: string;
  /** En cuántos espacios quedó la fila de auditoría. */
  workspaces: number;
  /**
   * La persona tiene una identidad del proveedor enlazada: entra sin contraseña y no notaría
   * que alguien le puso una. El comando igual genera el enlace, y se lo avisa a quien opera.
   */
  signsInWithProvider: boolean;
}

/**
 * Un administrador genera el enlace de un miembro. Solo existe en una instalación sin correo.
 * Reemplaza el enlace anterior de esa persona, si tenía uno.
 */
export async function createResetLinkAsAdmin(
  db: Database,
  actor: Actor,
  input: { workspaceId: string; userId: string; address?: string | null },
  options: ResetSetup & { mailConfigured: boolean; now?: Date },
): Promise<CreatedResetLink> {
  const now = options.now ?? new Date();
  const forbidden = (reason: string) =>
    new AppError("forbidden", `Not allowed: passwordReset.create (${reason})`, {
      details: { action: "passwordReset.create", reason },
    });
  const notFound = () => new AppError("not_found", "Member not found");
  return db.transaction(async (tx) => {
    // Se decide con lo que dice la base ahora, no con el actor que traía la petición. El
    // identificador de la otra persona se revisa después del permiso: a quien no administra
    // miembros se le responde lo mismo, exista o no.
    const decision = await readResetAccess(
      tx,
      { actorUserId: actor.userId, workspaceId: input.workspaceId, targetUserId: input.userId },
      options,
    );
    if (decision && !decision.allowed) throw forbidden(decision.reason);
    if (options.mailConfigured) throw forbidden(MAIL_CONFIGURED_REASON);
    if (!decision) throw notFound();
    const [target] = await tx
      .select({ id: user.id, email: user.email, name: user.name })
      .from(user)
      .where(eq(user.id, input.userId));
    if (!target) throw notFound();

    const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);
    const token = await replaceReset(tx, {
      userId: target.id,
      origin: "admin",
      createdBy: actor.userId,
      workspaceId: input.workspaceId,
      expiresAt,
    });
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actorId: actor.userId,
      action: "password_reset.link_created",
      entityType: "user",
      entityId: target.id,
      before: null,
      after: { email: target.email, origin: "admin", expiresAt },
      ip: input.address ?? null,
    });
    return { token, email: target.email, name: target.name, expiresAt };
  });
}

// ── Camino de quien opera la instalación: el comando de consola ────────────────────────

/**
 * Quien opera la instalación genera el enlace de una persona por su correo. Es la salida cuando
 * nadie puede generarlo desde la pantalla: la única propietaria de una instalación sin correo,
 * quien está en espacios sin un administrador en común, o quien perdió su casilla en una
 * instalación con correo. Sirve con o sin correo configurado.
 *
 * Quien opera ya tiene la base y las llaves: este camino no le da nada que no tuviera. Por eso
 * no pasa por las reglas de los administradores. Reemplaza el enlace anterior de la persona y
 * deja una fila de auditoría sin autor en cada uno de sus espacios. Devuelve nulo si no hay
 * cuenta con ese correo.
 *
 * El vencimiento se cuenta con el reloj de la base, no con el de la máquina donde corre el
 * comando: esa máquina puede ser cualquiera (en serverless, la de quien opera) y un reloj
 * corrido dejaría un enlace que vive de más o que nace vencido. `now` es solo para las pruebas.
 */
export async function createResetLinkAsOperator(
  db: Database,
  input: { email: string },
  now?: Date,
): Promise<OperatorResetLink | null> {
  const email = normalizeEmail(input.email);
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: user.id, email: user.email, name: user.name })
      .from(user)
      .where(eq(user.email, email));
    if (!target) return null;
    const memberships = await membershipsOf(tx, target.id);
    const identities = await tx
      .select({ id: account.id })
      .from(account)
      .where(and(eq(account.userId, target.id), ne(account.providerId, CREDENTIAL_PROVIDER)))
      .limit(1);
    const start = now ?? (await databaseNow(tx));
    const expiresAt = new Date(start.getTime() + PASSWORD_RESET_TTL_MS);
    const token = await replaceReset(tx, {
      userId: target.id,
      origin: "operator",
      createdBy: null,
      workspaceId: null,
      expiresAt,
    });
    for (const m of memberships) {
      await recordAudit(tx, {
        workspaceId: m.workspaceId,
        actorId: null,
        action: "password_reset.operator_link_created",
        entityType: "user",
        entityId: target.id,
        before: null,
        after: { email: target.email, origin: "operator", expiresAt },
        ip: null,
      });
    }
    return {
      token,
      userId: target.id,
      email: target.email,
      name: target.name,
      expiresAt,
      workspaces: memberships.length,
      signsInWithProvider: identities.length > 0,
    };
  });
}

/** La hora de la base: la misma para todo el que genera un enlace, corra donde corra. */
async function databaseNow(db: DatabaseExecutor): Promise<Date> {
  // En milisegundos: un número se lee igual con cualquier formato de fecha de la conexión.
  const result = await db.execute<{ ms: unknown }>(
    sql`select (extract(epoch from now()) * 1000)::float8 as ms`,
  );
  const ms = Number(result.rows[0]?.ms);
  if (!Number.isFinite(ms)) throw new Error("The database did not return its time");
  return new Date(Math.floor(ms));
}

// ── Usar el enlace ─────────────────────────────────────────────────────────────────────

interface ResetRow {
  id: string;
  userId: string;
  origin: PasswordResetOrigin;
  createdBy: string | null;
  workspaceId: string | null;
  expiresAt: Date;
}

/**
 * ¿El enlace sigue valiendo? Uno hecho por un administrador vale mientras esa persona todavía
 * pueda reponerle el acceso a su dueño: si la quitaron o le bajaron el rol, o si el dueño ya
 * puede entrar con el proveedor de identidad, el enlace que quedó hecho ya no sirve. Los que
 * llegaron por correo o salieron del comando de quien opera valen hasta que vencen: no hay
 * permiso de nadie que volver a comprobar.
 *
 * Cada origen se nombra: uno nuevo no vale hasta que alguien decida aquí su regla.
 */
async function resetStillValid(
  db: DatabaseExecutor,
  row: ResetRow,
  now: Date,
  setup: ResetSetup,
): Promise<boolean> {
  if (row.expiresAt <= now) return false;
  switch (row.origin) {
    case "email":
    case "operator":
      return true;
    case "admin": {
      if (!row.createdBy || !row.workspaceId) return false;
      const decision = await readResetAccess(
        db,
        { actorUserId: row.createdBy, workspaceId: row.workspaceId, targetUserId: row.userId },
        setup,
      );
      // Nulo: la persona ya no es miembro del espacio desde el que se generó.
      return decision?.allowed === true;
    }
    default:
      // Una fila que dejó una versión más nueva, vista después de volver a esta: no vale.
      row.origin satisfies never;
      return false;
  }
}

const resetColumns = {
  id: passwordReset.id,
  userId: passwordReset.userId,
  origin: passwordReset.origin,
  createdBy: passwordReset.createdBy,
  workspaceId: passwordReset.workspaceId,
  expiresAt: passwordReset.expiresAt,
};

/** Un token que no tiene la forma de los que se generan no es de ningún enlace. */
function looksLikeToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{20,200}$/.test(token);
}

export interface PasswordResetView {
  /** De quién es la cuenta, para que la persona vea qué contraseña está cambiando. */
  email: string;
}

/** El correo y el nombre de la cuenta de un enlace vigente, o nulo. */
async function validResetOwner(
  db: DatabaseExecutor,
  token: string,
  now: Date,
  setup: ResetSetup,
): Promise<{ email: string; name: string } | null> {
  if (!looksLikeToken(token)) return null;
  const [row] = await db
    .select({ ...resetColumns, email: user.email, name: user.name })
    .from(passwordReset)
    .innerJoin(user, eq(user.id, passwordReset.userId))
    .where(eq(passwordReset.tokenHash, hashToken(token)));
  if (!row || !(await resetStillValid(db, row, now, setup))) return null;
  return { email: row.email, name: row.name };
}

/**
 * Busca un enlace vigente por su token. Usado, vencido, reemplazado o inexistente: nada.
 * `setup` dice si la instalación tiene proveedor de identidad; sin decirlo se supone que sí.
 */
export async function findPasswordReset(
  db: DatabaseExecutor,
  token: string,
  now = new Date(),
  setup: ResetSetup = STRICT_SETUP,
): Promise<PasswordResetView | null> {
  const owner = await validResetOwner(db, token, now, setup);
  return owner ? { email: owner.email } : null;
}

export interface CompletedReset {
  userId: string;
  email: string;
  name: string;
  locale: string | null;
  origin: PasswordResetOrigin;
  sessionsClosed: number;
}

/**
 * Cambia la contraseña con un enlace. Todo ocurre en una transacción que bloquea la fila del
 * enlace: usado desde dos pestañas a la vez, sirve una sola vez. Cambia la contraseña, borra el
 * enlace, cierra todas las sesiones de la persona y olvida sus intentos fallidos de entrada.
 * Una entrada con la contraseña de antes que corra justo al mismo tiempo tampoco queda dentro.
 *
 * Lanza `validation_failed` si la contraseña no cumple (el enlace sigue sirviendo) y
 * `not_found` si el enlace ya no vale. El largo y la lista de comunes se miran antes que el
 * enlace; que no se arme con el correo o el nombre de la cuenta, cuando el enlace ya dijo de quién
 * es.
 */
export async function completePasswordReset(
  db: Database,
  input: { token: string; password: string; address?: string | null },
  now = new Date(),
  setup: ResetSetup = STRICT_SETUP,
): Promise<CompletedReset> {
  assertPasswordAllowed(input.password);
  // The same link sent many times runs one at a time: those waiting find it used and hash nothing.
  return oneAtATime(hashToken(input.token), () => applyPasswordReset(db, input, now, setup));
}

async function applyPasswordReset(
  db: Database,
  input: { token: string; password: string; address?: string | null },
  now: Date,
  setup: ResetSetup,
): Promise<CompletedReset> {
  const invalid = () => new AppError("not_found", "Password reset link not valid");
  // Transformar la contraseña cuesta: se hace solo si el enlace existe, y antes de abrir la
  // transacción para no tener la fila tomada mientras tanto.
  const owner = await validResetOwner(db, input.token, now, setup);
  if (!owner) throw invalid();
  assertPasswordAllowed(input.password, owner);
  // Quien llega aquí trae un enlace válido: con la fila llena espera su turno (ADR 0133).
  const passwordHash = await hashPassword(input.password, { whenFull: "wait" });

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select(resetColumns)
      .from(passwordReset)
      .where(eq(passwordReset.tokenHash, hashToken(input.token)))
      .for("update");
    if (!row || !(await resetStillValid(tx, row, now, setup))) throw invalid();
    const [owner] = await tx
      .select({ id: user.id, email: user.email, name: user.name, locale: user.locale })
      .from(user)
      .where(eq(user.id, row.userId));
    if (!owner) throw invalid();

    // El orden importa: primero se toca la fila de la cuenta y después se borran las sesiones.
    // Una entrada con la contraseña de antes que esté a medio comprobar espera sobre esa fila y
    // se anula sola al ver que la contraseña cambió (ver `signIn` en `./service`).
    const changed = await tx
      .update(account)
      .set({ password: passwordHash })
      .where(and(eq(account.userId, owner.id), eq(account.providerId, CREDENTIAL_PROVIDER)))
      .returning({ id: account.id });
    if (changed.length === 0) {
      // La cuenta no tenía contraseña (entraba solo con el proveedor de identidad): ahora tiene.
      await tx.insert(account).values({
        userId: owner.id,
        providerId: CREDENTIAL_PROVIDER,
        accountId: owner.id,
        password: passwordHash,
      });
    }
    await tx.delete(passwordReset).where(eq(passwordReset.id, row.id));
    // Quien abrió un enlace que llegó por correo demostró que esa casilla es suya. Va antes de
    // tomar las sesiones: la fila de la persona es el turno de sus entradas (`activateSession`,
    // ADR 0112), que la toman primero y después las sesiones. Con el orden al revés, este cambio
    // y una entrada de la misma persona se esperarían el uno al otro.
    if (row.origin === "email") {
      await tx
        .update(user)
        .set({ emailVerified: true })
        .where(and(eq(user.id, owner.id), eq(user.emailVerified, false)));
    }
    const closed = await closeSessions(tx, owner.id);
    // Si la cuenta estaba frenada por intentos fallidos, la contraseña nueva entra de inmediato.
    await clearAttempts(tx, emailKey(owner.email));

    const memberships = await membershipsOf(tx, owner.id);
    for (const m of memberships) {
      await recordAudit(tx, {
        workspaceId: m.workspaceId,
        // Quien tiene el enlace actúa como el dueño de la cuenta. `origin` y `linkCreatedBy`
        // dicen por dónde le llegó.
        actorId: owner.id,
        action: "password_reset.completed",
        entityType: "user",
        entityId: owner.id,
        before: null,
        after: {
          email: owner.email,
          origin: row.origin,
          linkCreatedBy: row.createdBy,
          sessionsClosed: closed,
        },
        ip: input.address ?? null,
      });
    }
    return {
      userId: owner.id,
      email: owner.email,
      name: owner.name,
      locale: owner.locale ?? memberships[0]?.locale ?? null,
      origin: row.origin,
      sessionsClosed: closed,
    };
  });
}

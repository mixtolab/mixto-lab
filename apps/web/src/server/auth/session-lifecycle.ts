/**
 * Cómo nace una sesión, cuánto vive y cuántas puede tener abiertas una cuenta (ADR 0112, otro cambio;
 * SA-12 y SA-13 de la lista de control). Es un complemento de la librería: `./auth` lo engancha y
 * así lo cumple todo camino que abre o lee una sesión, sin que cada pantalla tenga que acordarse.
 *
 * - **Nace pendiente.** La librería escribe la fila nueva fuera de cualquier transacción nuestra.
 *   Por eso nace con un vencimiento ya pasado (`PENDING_EXPIRES_AT`): no abre nada hasta que
 *   `activateSession` la deja vigente. Una entrada que se corta entre las dos cosas deja una fila
 *   que no abre nada. La limpieza de cada hora no la borra mientras pudiera servir: la deja tanto
 *   como la vida máxima más larga que se puede configurar (`RETENTION.pendingSessionsMs`).
 * - **La sesión que traía la cookie deja de valer** al nacer la nueva (SA-12), sea de la misma
 *   cuenta o de otra. Pasa solo cuando la librería ya comprobó quién entra: si la entrada falla, la
 *   sesión de antes sigue.
 * - **El tope de sesiones por cuenta** lo cuida `activateSession`, con el turno de la cuenta (su
 *   fila de persona, tomada con candado) y después todas sus sesiones: las entradas de una misma
 *   cuenta van en fila, de a una, y cada una ve lo que dejó la anterior. Al pasarse, se cierra la
 *   usada hace más tiempo.
 * - **La vida máxima** se mira en cada lectura de la sesión: una sesión abierta hace más que eso se
 *   borra aunque se haya usado ayer. Se mide con la hora de la base en las dos puntas: la base pone
 *   la hora de apertura al dejar vigente la sesión y la base la compara con su propia hora. Así no
 *   depende del reloj de cada instancia de la app.
 *
 * Nada de esto escribe un token en el registro.
 */
import {
  type AppConfig,
  type Logger,
  SESSION_MAX_AGE_HOURS_DEFAULT,
  SESSION_MAX_PER_ACCOUNT_DEFAULT,
  SESSION_PENDING_EXPIRES_AT_MS,
} from "@mixto/core";
import { type Database, type DatabaseExecutor, session, user } from "@mixto/db";
import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { generateRandomString } from "better-auth/crypto";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { SESSION_EXPIRES_IN_SECONDS } from "./policy";
import { lockSessionsOf } from "./users";

const SIGN_OUT_ENDPOINT = "/sign-out";

/** La ruta de la librería que lee la sesión. Toda lectura de la app pasa por ella. */
export const GET_SESSION_ENDPOINT = "/get-session";

/** Lo que responde una entrada cuya sesión se cerró antes de quedar vigente. */
export const SESSION_CLOSED_MEANWHILE = "SESSION_CLOSED_MEANWHILE";

export interface SessionLimits {
  /** Segundos que vive como máximo una sesión desde que se abrió, se use o no. */
  maxAgeSeconds: number;
  /** Sesiones vigentes que puede tener abiertas una misma cuenta. */
  maxPerAccount: number;
}

/** Lo que mira este módulo de la configuración. Lo que falta toma el valor de fábrica. */
export type SessionLimitsConfig = Partial<
  Pick<AppConfig, "SESSION_MAX_AGE_HOURS" | "SESSION_MAX_PER_ACCOUNT">
>;

export function sessionLimitsFrom(config: SessionLimitsConfig): SessionLimits {
  return {
    maxAgeSeconds: (config.SESSION_MAX_AGE_HOURS ?? SESSION_MAX_AGE_HOURS_DEFAULT) * 60 * 60,
    maxPerAccount: config.SESSION_MAX_PER_ACCOUNT ?? SESSION_MAX_PER_ACCOUNT_DEFAULT,
  };
}

/**
 * Un token de sesión nuevo, con la misma forma y el mismo largo que los que pone la librería al
 * abrir una sesión. Lo usa el cambio de contraseña para la sesión que lo pide (`./account`).
 */
export const newSessionToken = (): string => generateRandomString(32, "a-z", "A-Z", "0-9");

/**
 * El vencimiento con que nace toda sesión. Ya pasó, así que la librería no la acepta hasta que
 * `activateSession` le pone el de verdad. Ninguna sesión vigente lo tiene.
 */
export const PENDING_EXPIRES_AT = new Date(SESSION_PENDING_EXPIRES_AT_MS);

const isPending = (expiresAt: Date): boolean =>
  expiresAt.getTime() === PENDING_EXPIRES_AT.getTime();

/**
 * La sesión se abrió hace la vida máxima o más, mirado con la hora de la base. La hora de apertura
 * (`created_at`) también la pone la base, al dejar vigente la sesión (`activateSession`): las dos
 * puntas salen del mismo reloj, y un reloj corrido en una instancia de la app no le alarga ni le
 * acorta la vida a nadie.
 */
export const tooOld = (limits: SessionLimits): SQL<boolean> =>
  sql<boolean>`${session.createdAt} <= now() - make_interval(secs => ${limits.maxAgeSeconds})`;

/**
 * La sesión ya no abre nada: vencida (con la misma regla de la librería, que la acepta hasta su
 * hora de vencimiento y lo mira con la hora de la app) o vieja (`tooOld`, que lo dice la base).
 */
const ended = (row: { expiresAt: Date; tooOld: boolean }, now: Date) =>
  row.expiresAt.getTime() < now.getTime() || row.tooOld;

/**
 * Borra la sesión de ese token si se abrió hace la vida máxima o más, y dice de quién era. Corre
 * antes de cada lectura de la librería: una sesión vieja llega a la lectura ya borrada, y la
 * librería responde que no hay sesión y quita la cookie.
 */
export async function closeIfTooOld(
  db: DatabaseExecutor,
  token: string,
  limits: SessionLimits,
): Promise<string | null> {
  const [closed] = await db
    .delete(session)
    .where(and(eq(session.token, token), tooOld(limits)))
    .returning({ userId: session.userId });
  return closed?.userId ?? null;
}

/** El token de la cookie de sesión de la petición, si trae una con buena firma. */
async function cookieToken(ctx: GenericEndpointContext): Promise<string | null> {
  const token = await ctx.getSignedCookie(
    ctx.context.authCookies.sessionToken.name,
    ctx.context.secret,
  );
  return typeof token === "string" && token !== "" ? token : null;
}

export type ActivateResult = { ok: true; closed: number } | { ok: false };

/** Cómo se toman con candado las sesiones de una cuenta. `lockSessionsOf`, salvo en las pruebas. */
export type LockSessions = (tx: DatabaseExecutor, userId: string) => Promise<string[]>;

export interface ActivateOptions {
  /** La hora de la app, con la que la librería mira el vencimiento: la de la máquina. */
  clock?: () => Date;
  lock?: LockSessions;
}

/**
 * Deja vigente una sesión que nació pendiente y cuida el tope de su cuenta, en una transacción:
 *
 * 1. Toma el turno de la cuenta: su fila de persona, con candado (`for no key update`). Solo las
 *    activaciones lo toman así, y es lo primero que toman: las de una misma cuenta van en fila, de
 *    a una. Si la persona ya no existe, no hace nada.
 * 2. Toma con candado todas las sesiones de la cuenta, en el orden de su identificador
 *    (`lockSessionsOf`), igual que todo el que cierra sesiones (ADR 0060). Si la nueva ya no está
 *    (la cerró otra cosa en ese instante), no hace nada.
 * 3. Vuelve a leer las sesiones de la cuenta, con lo que la base dice de su edad.
 * 4. Borra las que ya no abren nada (vencidas o con más edad que la vida máxima). Las pendientes
 *    de otras entradas de la misma cuenta no se tocan: son de esas entradas.
 * 5. Si con la nueva la cuenta pasaría del tope, cierra las vigentes usadas hace más tiempo (la
 *    renovación más vieja; a igual renovación, la más vieja en abrirse).
 * 6. Deja vigente la nueva, con el vencimiento que le habría puesto la librería. La hora de
 *    apertura la pone la base en este paso: desde ahí cuenta la vida máxima.
 *
 * Por qué no se pasa del tope, entren cuantas entren a la vez. Una sesión solo queda vigente en el
 * paso 6, con el turno de su cuenta en la mano. Quien tiene el turno ve, en el paso 2, todas las
 * sesiones que ya quedaron vigentes: las dejaron activaciones que tuvieron el turno antes y ya
 * terminaron. Las que nacen mientras tanto están pendientes, no abren nada y su activación espera
 * el turno. No hay nada que volver a intentar.
 *
 * Por qué no se traba con nadie. El orden es siempre la persona y después sus sesiones. Los demás
 * que toman sesiones (cerrar las propias, cambiar la contraseña, cerrar las de un miembro, usar un
 * enlace de contraseña) o no tocan la fila de la persona o la tocan antes de las sesiones
 * (`completePasswordReset`). Escribir una sesión nueva o una fila de auditoría mira la fila de la
 * persona sin chocar con este candado.
 */
export async function activateSession(
  db: Database,
  input: { userId: string; sessionId: string },
  limits: SessionLimits,
  options: ActivateOptions = {},
): Promise<ActivateResult> {
  const clock = options.clock ?? (() => new Date());
  const lock = options.lock ?? lockSessionsOf;
  return db.transaction(async (tx): Promise<ActivateResult> => {
    const turn = await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, input.userId))
      .for("no key update");
    if (turn.length === 0) return { ok: false };
    const locked = new Set(await lock(tx, input.userId));
    if (!locked.has(input.sessionId)) return { ok: false };
    // La hora de la app se mira con los candados ya tomados: la espera no la deja atrasada.
    const now = clock();
    const rows = await tx
      .select({ id: session.id, expiresAt: session.expiresAt, tooOld: tooOld(limits) })
      .from(session)
      .where(eq(session.userId, input.userId))
      .orderBy(asc(session.updatedAt), asc(session.createdAt), asc(session.id));
    const open = (row: (typeof rows)[number]) =>
      row.id !== input.sessionId && !isPending(row.expiresAt) && !ended(row, now);
    // Inalcanzable con el turno: una sesión solo queda vigente con el turno de su cuenta tomado.
    // Si pasara (una fila escrita a mano), no se cuenta a ciegas: se deshace todo y la entrada
    // falla sin cerrar nada.
    if (rows.some((row) => !locked.has(row.id) && open(row))) {
      throw new Error("a session became active outside the turn of its account");
    }

    const own = rows.find((row) => row.id === input.sessionId);
    // Ya no está pendiente: otra cosa la dejó vigente o la cambió. No se toca.
    if (!own || !isPending(own.expiresAt)) return { ok: false };
    const mine = rows.filter((row) => locked.has(row.id) && row.id !== input.sessionId);
    const finished = mine
      .filter((row) => !isPending(row.expiresAt) && ended(row, now))
      .map((row) => row.id);
    const stillOpen = mine.filter(open);
    const over = Math.max(0, stillOpen.length - (limits.maxPerAccount - 1));
    const evicted = stillOpen.slice(0, over).map((row) => row.id);
    const gone = [...finished, ...evicted];
    if (gone.length > 0) await tx.delete(session).where(inArray(session.id, gone));

    const activated = await tx
      .update(session)
      .set({
        expiresAt: new Date(now.getTime() + SESSION_EXPIRES_IN_SECONDS * 1000),
        // La hora de apertura es de la base: la vida máxima se mide contra ella (`tooOld`).
        createdAt: sql`now()`,
      })
      .where(and(eq(session.id, input.sessionId), eq(session.expiresAt, PENDING_EXPIRES_AT)))
      .returning({ id: session.id });
    // Inalcanzable: la fila está tomada y se acaba de ver pendiente. Si pasara, se deshace todo,
    // también los cierres de arriba, en vez de cerrar sesiones sin abrir la nueva.
    if (activated.length === 0) throw new Error("the pending session changed while locked");
    return { ok: true, closed: evicted.length };
  });
}

export interface SessionLifecycleOptions {
  db: Database;
  limits: SessionLimits;
  logger: Logger;
}

/**
 * El complemento que engancha todo esto a la librería:
 * - antes de escribir una sesión nueva, borra la de la cookie y deja la nueva pendiente;
 * - después de cualquier ruta que entregó una sesión pendiente, la activa;
 * - antes de cada lectura de la sesión, borra la de la cookie si pasó la vida máxima.
 */
export function sessionLifecycle({
  db,
  limits,
  logger,
}: SessionLifecycleOptions): BetterAuthPlugin {
  return {
    id: "mixto-session-lifecycle",
    init() {
      return {
        options: {
          databaseHooks: {
            session: {
              create: {
                async before(_data, ctx) {
                  // Sin la petición no hay cookie que cerrar: la sesión nace igual, pendiente.
                  const previous = ctx ? await cookieToken(ctx) : null;
                  if (previous !== null) {
                    const [closed] = await db
                      .delete(session)
                      .where(eq(session.token, previous))
                      .returning({ userId: session.userId });
                    if (closed) {
                      logger.info("auth.previous_session_closed", { userId: closed.userId });
                    }
                  }
                  return { data: { expiresAt: PENDING_EXPIRES_AT } };
                },
              },
            },
          },
        },
      };
    },
    hooks: {
      before: [
        {
          // Salir borra la sesión aquí, antes que la librería: ella atrapa el error de su borrado,
          // vence la cookie igual y responde que salió, con la sesión viva (ADR 0245). Si
          // este borrado falla, el error sale entero y la cookie queda como estaba.
          matcher: (ctx) => ctx.path === SIGN_OUT_ENDPOINT,
          handler: createAuthMiddleware(async (ctx) => {
            const token = await cookieToken(ctx);
            if (token !== null) await db.delete(session).where(eq(session.token, token));
          }),
        },
        {
          matcher: (ctx) => ctx.path === GET_SESSION_ENDPOINT,
          handler: createAuthMiddleware(async (ctx) => {
            const token = await cookieToken(ctx);
            if (token === null) return;
            const userId = await closeIfTooOld(db, token, limits);
            if (userId !== null) logger.info("auth.session_max_age_reached", { userId });
          }),
        },
      ],
      after: [
        {
          // Toda ruta que entrega una sesión recién nacida: la entrada con contraseña, la que no
          // la pide (`./start-session`) y las que la librería sume. Una renovación entrega una
          // sesión vigente y no hace nada aquí.
          matcher: () => true,
          handler: createAuthMiddleware(async (ctx) => {
            const created = ctx.context.newSession?.session;
            if (!created || !isPending(new Date(created.expiresAt))) return;
            const result = await activateSession(
              db,
              { userId: created.userId, sessionId: created.id },
              limits,
            );
            if (!result.ok) {
              logger.warn("auth.session_closed_before_activation", { userId: created.userId });
              throw new APIError("UNAUTHORIZED", {
                code: SESSION_CLOSED_MEANWHILE,
                message: "The session was closed before it could start",
              });
            }
            if (result.closed > 0) {
              logger.info("auth.sessions_evicted", {
                userId: created.userId,
                closed: result.closed,
                maxPerAccount: limits.maxPerAccount,
              });
            }
          }),
        },
      ],
    },
  };
}

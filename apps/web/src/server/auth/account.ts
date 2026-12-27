/**
 * La cuenta de quien tiene sesión (ADR 0060): cambiar su contraseña escribiendo la actual, ver
 * sus sesiones abiertas y cerrar las demás o una sola. Quien llama pasa a la persona y su sesión
 * tal como las leyó de la cookie (`getSession`), nunca lo que diga el formulario.
 *
 * - Ver y cerrar sesiones pide que la sesión que pide haya vuelto a identificarse hace poco
 *   (SA-15, ADR 0117): escribió su contraseña aquí (`reidentifyWithPassword`) o volvió a
 *   identificarse en el proveedor (`markIdentified`, desde `./oidc`). Entrar no cuenta. Las dos
 *   puntas las mide la base con su hora (`session.identified_at`).
 * - Volver a identificarse le da un token nuevo a la sesión, en la misma instrucción que la marca:
 *   quien hubiera copiado su cookie antes no ve ni cierra nada.
 * - Ver, cerrar y la propia marca comprueban que la sesión siga teniendo el token que trajo la
 *   petición (`SessionRef`), no solo su número: una petición que leyó su sesión con la cookie de
 *   antes y sigue en curso cuando la dueña se identifica no ve, no cierra y no vuelve a estrenar
 *   token. De dos identificaciones a la vez desde la misma cookie, marca una sola.
 * - Comprobar la contraseña actual desde una sesión (para volver a identificarse o para cambiarla)
 *   cuenta en una clave de esa sesión (`sessionProofKey`), no en la del correo ni en la de la
 *   dirección: los fallos que cualquiera provoca en la pantalla de entrada no le cierran esta salida
 *   al dueño. Diez fallos entre las dos cosas las bloquean en esa sesión.
 * - Cambiar la contraseña toma primero el enlace de contraseña pendiente, después la fila de la
 *   cuenta y al final cierra las demás sesiones, en una transacción y en el mismo orden que usar
 *   un enlace (ADR 0020): una entrada con la contraseña de antes que corra a la vez no queda
 *   dentro, y un enlace usado a la vez espera su turno en vez de trabarse con el cambio.
 * - Cambiar la contraseña le da un token nuevo a la sesión que la cambia, en la misma transacción
 *   (ADR 0112, SA-12): quien hubiera copiado esa cookie queda fuera junto con las demás sesiones.
 * - Nada de esto devuelve el token de una sesión ni la contraseña guardada. Cada sesión se nombra
 *   por su identificador, que no sirve para entrar: la cookie lleva el token, firmado, y la sesión
 *   se busca por el token. El token que trajo la petición entra solo para compararlo con el de la
 *   sesión, como valor de una consulta. El token nuevo (del cambio de contraseña o de volver a
 *   identificarse) sale de aquí solo hacia quien pone la cookie (`issueSessionCookie`). Ninguno
 *   va en un resultado ni en el registro.
 */
import type { Logger } from "@mixto/core";
import {
  account,
  clearAttempts,
  countAttempt,
  type Database,
  type DatabaseExecutor,
  passwordReset,
  recordAudit,
  session,
  user,
} from "@mixto/db";
import { and, desc, eq, gt, inArray, not, sql } from "drizzle-orm";
import { hashPassword, type TurnOptions, verifyPassword } from "./password-hash";
import { membershipsOf } from "./password-reset";
import { PASSWORD_MAX_LENGTH, REAUTH_WINDOW_MS, SESSION_PROOF_THROTTLE } from "./policy";
import {
  newSessionToken,
  type SessionLimits,
  sessionLimitsFrom,
  tooOld,
} from "./session-lifecycle";
import { sessionProofKey } from "./throttle";
import {
  assertPasswordAllowed,
  CREDENTIAL_PROVIDER,
  closeSessions,
  lockSessionsOf,
  OIDC_PROVIDER_PREFIX,
} from "./users";

/**
 * Todo lo de este archivo lo pide una sesión abierta, que ya probó quién es: con la fila de
 * contraseñas llena espera su turno en vez de rechazarse (ADR 0133). Quien no tiene cuenta no llega.
 */
const WAIT_TURN: TurnOptions = { whenFull: "wait" };

// ── Volver a identificarse ─────────────────────────────────────────────────────────────

export interface AccountDeps {
  db: Database;
  logger: Logger;
  /** Reloj del límite de intentos. Las pruebas lo fijan. Qué es reciente lo dice la base. */
  now?: () => Date;
}

/**
 * La sesión de quien pide, tal como la trajo la petición: la persona, el número de la sesión y el
 * token de su cookie (`getPresentedSession`). El número dice cuál es; el token, que la petición
 * la leyó con la cookie que la sesión tiene hoy y no con una de antes de estrenar token.
 */
export interface SessionRef {
  userId: string;
  sessionId: string;
  /** El token que trajo la cookie de esta petición. Solo se compara; no se anota ni se devuelve. */
  sessionToken: string;
}

/**
 * La marca es de hace poco, dicho por la base con su hora (SA-15, ADR 0117). La hora de la marca
 * también la pone la base (`markIdentified`): las dos puntas salen del mismo reloj y el de la app
 * no decide. Una sesión que nunca se identificó (nula) no lo está.
 *
 * La hora es la del momento en que la base mira la fila (`clock_timestamp()`), no la del comienzo
 * de la transacción (`now()`): quien cierra espera primero los candados de las sesiones, y con la
 * hora del comienzo esa espera le alargaría el plazo.
 */
const markIsRecent = sql<boolean>`coalesce(${session.identifiedAt} >= clock_timestamp() - make_interval(secs => ${REAUTH_WINDOW_MS / 1000}), false)`;

/** Cómo está la sesión que trajo una petición frente a lo que pide haberse identificado. */
type Standing =
  /** Sigue con el token que trajo la petición y volvió a identificarse hace poco. */
  | "identified"
  /** Sigue con ese token, pero no se identificó o ya pasó el plazo. */
  | "not_identified"
  /** Ya no existe, no es de esa persona o ya no tiene ese token: la cookie de la petición no vale. */
  | "gone";

/**
 * Lee, en una sola instrucción, si la sesión sigue siendo la que trajo la petición y si su marca es
 * de hace poco. Es la única lectura de la marca: nadie la mira por el número de la sesión a secas.
 * Quien además cambia algo la llama dentro de su transacción, con la fila ya tomada con candado.
 */
async function standingOf(db: DatabaseExecutor, who: SessionRef): Promise<Standing> {
  const [own] = await db
    .select({
      presented: sql<boolean>`${session.token} = ${who.sessionToken}`,
      identified: markIsRecent,
    })
    .from(session)
    .where(and(eq(session.id, who.sessionId), eq(session.userId, who.userId)));
  if (!own?.presented) return "gone";
  return own.identified ? "identified" : "not_identified";
}

/**
 * ¿La sesión que trajo esta petición volvió a identificarse hace poco (SA-15, ADR 0117)? Es la
 * compuerta de todo lo delicado de la cuenta. Pide las dos cosas a la vez: que la marca sea de hace
 * poco, con la hora de la base, y que la sesión siga teniendo el token de la cookie de la petición.
 * Sin lo segundo, una petición que leyó su sesión con la cookie de antes pasaría apenas la dueña se
 * identifica, porque la marca y el token nuevo se ponen juntos sobre el mismo número de sesión.
 */
export async function identifiedRecently(db: DatabaseExecutor, who: SessionRef): Promise<boolean> {
  return (await standingOf(db, who)) === "identified";
}

/**
 * Marca la sesión como identificada ahora y le da un token nuevo, en una sola instrucción. La usan
 * los dos caminos para volver a identificarse: la contraseña (`reidentifyWithPassword`) y el
 * proveedor (`./oidc`). Devuelve el token nuevo, que sale de aquí solo hacia quien pone la cookie,
 * o nulo si la sesión ya no existe, no es de esa persona o ya no tiene el token que trajo la
 * petición.
 *
 * - Marca solo si la sesión sigue con el token de la petición (`sessionToken`), en la misma
 *   instrucción: de dos identificaciones a la vez desde la misma cookie gana una, y la otra no
 *   estrena otro token ni deja a la primera con una cookie que ya no vale. Tampoco marca una
 *   petición que llegó con la cookie de antes de un estreno.
 * - `ageSeconds` es cuánto antes de ahora probó la persona quién es. Con la contraseña es cero. Con
 *   el proveedor es lo que el propio token dice (`iat − auth_time`): una duración medida con el
 *   reloj del proveedor y restada a la hora de la base, sin comparar dos relojes.
 * - La hora de apertura no cambia: la vida máxima sigue contando desde que se entró (ADR 0112).
 * - Toca una sola fila y no espera otra: no se traba con quien toma las sesiones de la persona en
 *   orden (ADR 0060) ni con una activación (ADR 0112).
 */
export async function markIdentified(
  db: DatabaseExecutor,
  input: SessionRef & { ageSeconds: number },
): Promise<string | null> {
  if (!Number.isFinite(input.ageSeconds) || input.ageSeconds < 0) {
    throw new Error("the identification age must be a non-negative number of seconds");
  }
  const token = newSessionToken();
  const marked = await db
    .update(session)
    .set({
      token,
      identifiedAt: sql`now() - make_interval(secs => ${input.ageSeconds})`,
    })
    .where(
      and(
        eq(session.id, input.sessionId),
        eq(session.userId, input.userId),
        eq(session.token, input.sessionToken),
      ),
    )
    .returning({ id: session.id });
  return marked.length > 0 ? token : null;
}

export type ReidentifyResult =
  | { ok: true }
  | { ok: false; reason: "wrong_password" }
  | { ok: false; reason: "too_many_attempts"; retryAfterSeconds: number }
  /** La cuenta no tiene contraseña aquí: se identifica con el proveedor. */
  | { ok: false; reason: "no_password" }
  | { ok: false; reason: "session_closed" };

/** La sesión que vuelve a identificarse (la que queda marcada y estrena token) y lo que escribió. */
export interface ReidentifyInput extends SessionRef {
  currentPassword: string;
}

export interface ReidentifyDeps extends AccountDeps {
  /**
   * Pone en la respuesta la cookie de la sesión con su token nuevo (`issueSessionCookie`). Si
   * falla, la sesión queda marcada con un token que nadie tiene: quien pidió vuelve a entrar. El
   * token de antes no vuelve a valer en ningún caso.
   */
  issueSessionCookie: (token: string) => Promise<void>;
}

/**
 * Vuelve a identificarse con la contraseña desde la cuenta: si la escribe bien, la sesión queda
 * marcada (ver y cerrar sesiones por los próximos minutos) y estrena token (SA-15, ADR 0117). El
 * intento cuenta en la clave de esta sesión, con el mismo límite que el cambio de contraseña.
 */
export async function reidentifyWithPassword(
  deps: ReidentifyDeps,
  input: ReidentifyInput,
): Promise<ReidentifyResult> {
  const check = await checkCurrentPassword(deps, "reidentify", input);
  if (!check.ok) return check;
  const token = await markIdentified(deps.db, {
    userId: input.userId,
    sessionId: input.sessionId,
    sessionToken: input.sessionToken,
    ageSeconds: 0,
  });
  if (token === null) return SESSION_CLOSED;
  deps.logger.info("auth.reidentified", { userId: input.userId, by: "password" });
  await issueRotatedCookie(deps, input.userId, token);
  return { ok: true };
}

/** Cómo puede volver a identificarse una persona desde la cuenta. */
export interface IdentificationOptions {
  /** Tiene contraseña en la instalación. */
  password: boolean;
  /**
   * La instalación tiene un proveedor de identidad y la persona tiene enlazada una identidad de
   * proveedor. Solo decide si se muestra el botón: quién se identifica lo comprueba la vuelta.
   */
  provider: boolean;
}

/**
 * Qué caminos tiene la persona para volver a identificarse: su contraseña, si tiene una aquí, y el
 * proveedor (`providerConfigured`: la instalación tiene uno), si tiene una identidad de proveedor
 * enlazada. Quien tiene contraseña y la olvidó, pero entra con el proveedor, tiene igual el segundo.
 *
 * No le pregunta nada al proveedor: la pantalla no espera a nadie de afuera para dibujarse. Por eso
 * no distingue una identidad del proveedor de hoy de una de uno anterior (si la instalación cambió
 * de emisor); a quien solo tiene una de antes, la vuelta le dice que el proveedor no confirmó.
 */
export async function identificationOptions(
  db: DatabaseExecutor,
  userId: string,
  providerConfigured: boolean,
): Promise<IdentificationOptions> {
  const rows = await db
    .select({ providerId: account.providerId, password: account.password })
    .from(account)
    .where(eq(account.userId, userId));
  return {
    password: rows.some(
      (row) =>
        row.providerId === CREDENTIAL_PROVIDER &&
        typeof row.password === "string" &&
        row.password !== "",
    ),
    provider:
      providerConfigured && rows.some((row) => row.providerId.startsWith(OIDC_PROVIDER_PREFIX)),
  };
}

// ── Ver las sesiones ───────────────────────────────────────────────────────────────────

export interface OwnSession {
  /** El identificador de la fila. Sirve para cerrarla; para entrar no sirve. */
  id: string;
  startedAt: Date;
  /**
   * La última vez que la sesión se renovó. Se renueva al usarla, a lo más una vez al día
   * (`SESSION_UPDATE_AGE_SECONDS`): el último uso cae entre esta hora y un día después.
   */
  renewedAt: Date;
  expiresAt: Date;
  /** Lo que la sesión guardó al abrirse para reconocerla. Pueden faltar. */
  ipAddress: string | null;
  userAgent: string | null;
  /** Es la sesión de esta misma petición. */
  current: boolean;
}

export type ListOwnSessionsResult =
  | { ok: true; sessions: OwnSession[] }
  /** La sesión que pide no volvió a identificarse hace poco: no se muestra nada. */
  | { ok: false; reason: "identify_first" };

/**
 * Las sesiones vigentes de una persona: primero la de esta petición, después de la usada más
 * hace poco a la más antigua. Solo si la sesión que trajo la petición volvió a identificarse hace
 * poco (SA-15, ADR 0117; `identifiedRecently`): la lista dice desde dónde y con qué navegador está
 * abierta la cuenta, y eso no lo ve quien solo tiene una cookie copiada, tampoco con una petición
 * que ya estaba en curso cuando la dueña se identificó. Las vencidas no se muestran: ya no abren nada. Tampoco las
 * que se abrieron hace la vida máxima o más (`limits`, ADR 0112), que lo dice la base con su hora.
 */
export async function listOwnSessions(
  db: DatabaseExecutor,
  input: SessionRef,
  now: Date = new Date(),
  limits: SessionLimits = sessionLimitsFrom({}),
): Promise<ListOwnSessionsResult> {
  if (!(await identifiedRecently(db, input))) return IDENTIFY_FIRST;
  const rows = await db
    .select({
      id: session.id,
      startedAt: session.createdAt,
      renewedAt: session.updatedAt,
      expiresAt: session.expiresAt,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
    })
    .from(session)
    .where(and(eq(session.userId, input.userId), gt(session.expiresAt, now), not(tooOld(limits))))
    .orderBy(desc(session.updatedAt), desc(session.id));
  const sessions = rows.map((row) => ({ ...row, current: row.id === input.sessionId }));
  return {
    ok: true,
    sessions: [...sessions.filter((s) => s.current), ...sessions.filter((s) => !s.current)],
  };
}

// ── Probar otra vez quién se es con la contraseña ──────────────────────────────────────

/** Para qué se pide la contraseña actual. Va en el nombre de lo que queda en el registro. */
type PasswordUse = "password_change" | "reidentify";

type PasswordCheck =
  /** La escribió bien. `stored` es la guardada con la que se comparó. */
  | { ok: true; stored: string }
  | { ok: false; reason: "wrong_password" }
  | { ok: false; reason: "too_many_attempts"; retryAfterSeconds: number }
  /** La cuenta no tiene contraseña: entra solo con el proveedor de identidad. */
  | { ok: false; reason: "no_password" }
  | { ok: false; reason: "session_closed" };

const SESSION_CLOSED = { ok: false, reason: "session_closed" } as const;
const IDENTIFY_FIRST = { ok: false, reason: "identify_first" } as const;

const credentialOf = (userId: string) =>
  and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER));

/** Dice si la persona tiene contraseña en la instalación, o entra solo con el proveedor. */
export async function hasLocalPassword(db: DatabaseExecutor, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ password: account.password })
    .from(account)
    .where(credentialOf(userId));
  return typeof row?.password === "string" && row.password !== "";
}

/** Una contraseña más larga que el máximo no puede ser la de nadie; igual cuenta como intento. */
const typedPassword = (password: string): string => password.slice(0, PASSWORD_MAX_LENGTH + 1);

const retryAfterSeconds = (until: Date, at: Date): number =>
  Math.max(1, Math.ceil((until.getTime() - at.getTime()) / 1000));

/**
 * Comprueba la contraseña actual de quien pide desde una sesión abierta. Todo lo que la pide
 * (volver a identificarse y cambiarla) pasa por aquí, así sus fallos se suman en un solo contador.
 *
 * - El intento cuenta en la clave de la sesión (`sessionProofKey`), antes de comprobar: una ráfaga
 *   de intentos a la vez no pasa del máximo. No cuenta en la huella del correo ni en la dirección,
 *   así que los fallos que cualquiera provoca en la pantalla de entrada no bloquean esto, y lo que
 *   se falla aquí no bloquea la entrada. Solo quien tiene esta sesión puede gastar su contador.
 * - Acertar borra el contador de la sesión.
 * - Con la clave en el número de la sesión, estrenar token no lo reinicia.
 *
 * Corre fuera de cualquier transacción: dentro, un fallo que la deshiciera desharía también la
 * cuenta del intento.
 */
async function checkCurrentPassword(
  deps: AccountDeps,
  what: PasswordUse,
  input: { userId: string; sessionId: string; currentPassword: string },
): Promise<PasswordCheck> {
  const { db, logger } = deps;
  const [found] = await db
    .select({ id: user.id, password: account.password })
    .from(user)
    .leftJoin(
      account,
      and(eq(account.userId, user.id), eq(account.providerId, CREDENTIAL_PROVIDER)),
    )
    .where(eq(user.id, input.userId));
  if (!found) return SESSION_CLOSED;
  const stored = found.password;
  if (!stored) return { ok: false, reason: "no_password" };
  // Vacía no puede ser la contraseña de nadie (tiene un largo mínimo): no se gasta un intento.
  if (input.currentPassword === "") return { ok: false, reason: "wrong_password" };

  const at = deps.now?.() ?? new Date();
  const key = sessionProofKey(input.sessionId);
  const state = await countAttempt(db, key, SESSION_PROOF_THROTTLE, at);
  if (state.blocked) {
    logger.warn(`auth.${what}_blocked`, { by: "session", until: state.until });
    return {
      ok: false,
      reason: "too_many_attempts",
      retryAfterSeconds: retryAfterSeconds(state.until, at),
    };
  }
  if (!(await verifyPassword(stored, typedPassword(input.currentPassword), WAIT_TURN))) {
    logger.info(`auth.${what}_rejected`, { userId: input.userId });
    return { ok: false, reason: "wrong_password" };
  }
  await clearAttempts(db, key);
  return { ok: true, stored };
}

// ── Cerrar las sesiones propias ────────────────────────────────────────────────────────

export type CloseOwnSessionsResult =
  | { ok: true; closed: number }
  /**
   * La sesión que pidió el cierre ya no existe, o ya no tiene el token que trajo la petición: con
   * esa cookie no queda nada que hacer aquí.
   */
  | { ok: false; reason: "session_closed" }
  /** La sesión que pide no volvió a identificarse hace poco: no se cierra nada. */
  | { ok: false; reason: "identify_first" };

/** La sesión que pide el cierre (nunca se cierra por aquí) y qué cerrar. */
export interface CloseOwnSessionsInput extends SessionRef {
  /** Cierra solo esta. Sin ella, todas las demás. */
  only?: string;
  address: string | null;
}

/**
 * Cierra las demás sesiones de la persona o, con `only`, una sola. La sesión que pide nunca se
 * cierra por aquí: para eso está salir. Una sesión que no existe o es de otra persona no se
 * cierra y se responde igual que si ya estuviera cerrada, sin decir nada de ella.
 *
 * Antes la sesión que pide tiene que haber vuelto a identificarse hace poco (SA-15, ADR 0117), con
 * la contraseña o con el proveedor. Tener la sesión no basta: quien la hubiera robado cerraría las
 * de su dueño cada vez que este volviera a entrar. La base lo mira con su hora, dentro de la misma
 * transacción que cierra y con los candados ya tomados: lo que se esperó por ellos cuenta.
 *
 * Todo pasa con las sesiones de la persona tomadas con candado, y solo si la sesión que pide
 * sigue abierta y con el token que trajo la petición: si otra sesión la cerró un instante antes, o
 * estrenó token mientras esta petición esperaba, ya no cierra nada.
 */
export async function closeOwnSessions(
  deps: AccountDeps,
  input: CloseOwnSessionsInput,
): Promise<CloseOwnSessionsResult> {
  return deps.db.transaction(async (tx): Promise<CloseOwnSessionsResult> => {
    const open = await lockSessionsOf(tx, input.userId);
    if (!open.includes(input.sessionId)) return SESSION_CLOSED;
    // Con la fila tomada, nadie le cambia el token ni la marca hasta que esto termine.
    const standing = await standingOf(tx, input);
    if (standing === "gone") return SESSION_CLOSED;
    if (standing !== "identified") {
      deps.logger.info("auth.sessions_close_rejected", { userId: input.userId });
      return IDENTIFY_FIRST;
    }
    let closed: number;
    if (input.only === undefined) {
      closed = await closeSessions(tx, input.userId, { keep: input.sessionId });
    } else {
      if (input.only === input.sessionId || !open.includes(input.only))
        return { ok: true, closed: 0 };
      const deleted = await tx
        .delete(session)
        .where(and(eq(session.id, input.only), eq(session.userId, input.userId)))
        .returning({ id: session.id });
      closed = deleted.length;
    }
    if (closed > 0) {
      await auditOwnAccount(tx, input.userId, "account.sessions_closed", {
        sessionsClosed: closed,
        address: input.address,
      });
    }
    return { ok: true, closed };
  });
}

// ── Cambiar la contraseña ──────────────────────────────────────────────────────────────

export interface ChangePasswordInput {
  userId: string;
  /** La sesión que pide el cambio. Es la única que queda abierta. */
  sessionId: string;
  currentPassword: string;
  newPassword: string;
  /** La dirección de quien pide, si la instalación dice de dónde sale (`clientAddress`). */
  address: string | null;
}

export type ChangePasswordResult =
  | {
      ok: true;
      sessionsClosed: number;
      /** Para el aviso por correo: a quién, cómo se llama y en qué idioma. */
      email: string;
      name: string;
      locale: string | null;
    }
  | { ok: false; reason: "wrong_password" }
  | { ok: false; reason: "too_many_attempts"; retryAfterSeconds: number }
  /** La cuenta no tiene contraseña: entra solo con el proveedor de identidad. */
  | { ok: false; reason: "no_password" }
  /** La contraseña cambió entre la comprobación y el cambio (otro cambio, o un enlace). */
  | { ok: false; reason: "changed_meanwhile" }
  | { ok: false; reason: "session_closed" };

/**
 * Lo mismo que volver a identificarse: `issueSessionCookie` pone la cookie de la sesión que pidió
 * el cambio, con su token nuevo, una vez confirmado el cambio. Si falla, la sesión queda con su
 * token nuevo y sin cookie que lo lleve: quien cambió la contraseña vuelve a entrar, ya con la
 * nueva. El token de antes no vuelve a valer en ningún caso.
 */
export type ChangePasswordDeps = ReidentifyDeps;

/** El cambio quedó hecho; `token` es el nuevo de la sesión que lo pidió y no sale de aquí. */
type Changed = { changed: Extract<ChangePasswordResult, { ok: true }>; token: string };

/**
 * Cuántas veces el cambio vuelve a empezar porque otra entrada rehízo la contraseña guardada con
 * el costo de hoy (ADR 0096). Eso pasa a lo más una vez por persona y por cambio de costo; el
 * margen es para no depender de eso. Pasado el tope, responde `changed_meanwhile`: no cambia nada.
 */
const REHASH_RETRIES = 3;

/** Lo guardado ya no es lo que se comprobó: el cambio vuelve a mirar antes de seguir. */
type Moved = { moved: true; stored: string | null };

/**
 * Cambia la contraseña de quien pide, si escribe bien la actual. Deja abierta la sesión que
 * pidió el cambio, con un token nuevo cuya cookie pone `deps.issueSessionCookie`, y cierra todas
 * las demás. Lanza `validation_failed` si la nueva no cumple (el
 * largo, que no sea común ni se arme con su correo o su nombre); eso no cuenta como intento,
 * porque no se llegó a probar la actual.
 *
 * El intento se cuenta y se resuelve fuera de la transacción del cambio (`checkCurrentPassword`):
 * dentro, un fallo que deshiciera la transacción desharía también su propia cuenta. Cuenta en el
 * mismo contador de la sesión que volver a identificarse (ADR 0117).
 *
 * Si entre la comprobación y el cambio lo guardado es otro, puede ser que otra entrada solo lo
 * haya rehecho con el costo de hoy: si la actual entra también con lo de ahora, la contraseña no
 * cambió y el cambio sigue. Si no entra, cambió de verdad (`changed_meanwhile`).
 */
export async function changeOwnPassword(
  deps: ChangePasswordDeps,
  input: ChangePasswordInput,
): Promise<ChangePasswordResult> {
  const { db } = deps;
  assertPasswordAllowed(input.newPassword);
  const [person] = await db
    .select({ email: user.email, name: user.name })
    .from(user)
    .where(eq(user.id, input.userId));
  if (!person) return SESSION_CLOSED;
  assertPasswordAllowed(input.newPassword, person);
  const check = await checkCurrentPassword(deps, "password_change", input);
  if (!check.ok) return check;

  // Transformar la contraseña cuesta: se hace antes de abrir la transacción, para no tener las
  // filas tomadas mientras tanto.
  const passwordHash = await hashPassword(input.newPassword, WAIT_TURN);
  let stored = check.stored;
  for (let round = 0; ; round += 1) {
    const result = await replacePassword(deps, input, stored, passwordHash);
    if ("changed" in result) {
      await issueRotatedCookie(deps, input.userId, result.token);
      return result.changed;
    }
    if (!("moved" in result)) return result;
    const now = result.stored;
    if (
      round >= REHASH_RETRIES ||
      now === null ||
      !(await verifyPassword(now, typedPassword(input.currentPassword), WAIT_TURN))
    ) {
      return { ok: false, reason: "changed_meanwhile" };
    }
    stored = now;
  }
}

/**
 * Pone la cookie del token nuevo, ya hecho el cambio o la marca. Si no se puede, lo hecho igual
 * quedó: se anota (sin el token) y quien lo pidió vuelve a entrar.
 */
async function issueRotatedCookie(
  deps: Pick<ReidentifyDeps, "issueSessionCookie" | "logger">,
  userId: string,
  token: string,
): Promise<void> {
  try {
    await deps.issueSessionCookie(token);
  } catch (error) {
    deps.logger.error("auth.rotated_session_cookie_failed", { userId, error });
  }
}

/**
 * La transacción del cambio: escribe `passwordHash` solo si lo guardado sigue siendo `stored`.
 * Si es otro, no toca nada y lo devuelve (`Moved`).
 */
async function replacePassword(
  deps: AccountDeps,
  input: ChangePasswordInput,
  stored: string,
  passwordHash: string,
): Promise<Changed | ChangePasswordResult | Moved> {
  const { db, logger } = deps;
  return db.transaction(async (tx): Promise<Changed | ChangePasswordResult | Moved> => {
    // El orden importa, y es el mismo de quien usa un enlace de contraseña (ADR 0020): primero
    // el enlace pendiente, después la fila de la cuenta y al final las sesiones. Con el enlace
    // al final, un enlace usado a la vez lo tendría tomado mientras espera la cuenta, este cambio
    // tendría la cuenta mientras espera el enlace, y la base abortaría a uno de los dos.
    const pending = await tx
      .select({ id: passwordReset.id })
      .from(passwordReset)
      .where(eq(passwordReset.userId, input.userId))
      .for("update");
    const [locked] = await tx
      .select({ password: account.password })
      .from(account)
      .where(credentialOf(input.userId))
      .for("update");
    if (locked?.password !== stored) return { moved: true, stored: locked?.password ?? null };
    const open = await lockSessionsOf(tx, input.userId);
    if (!open.includes(input.sessionId)) return SESSION_CLOSED;

    await tx.update(account).set({ password: passwordHash }).where(credentialOf(input.userId));
    const closed = await closeSessions(tx, input.userId, { keep: input.sessionId });
    // La sesión que pide el cambio sigue, con otro token (SA-12): si alguien tenía copia de su
    // cookie, queda fuera igual que las demás. Su hora de apertura no cambia, así que la vida
    // máxima sigue contando desde que se entró (ADR 0112).
    const token = newSessionToken();
    await tx.update(session).set({ token }).where(eq(session.id, input.sessionId));
    // Un enlace para elegir contraseña que quedara pendiente ya no le hace falta a nadie, y con
    // él alguien podría cambiarla otra vez después de este cambio. Se borra el que se tomó al
    // empezar, por su identificador: uno que naciera mientras tanto no está tomado, y borrarlo
    // aquí sería tocar una fila fuera del orden.
    if (pending.length > 0) {
      await tx.delete(passwordReset).where(
        inArray(
          passwordReset.id,
          pending.map((row) => row.id),
        ),
      );
    }
    const owner = await auditOwnAccount(tx, input.userId, "account.password_changed", {
      sessionsClosed: closed,
      address: input.address,
    });
    logger.info("auth.password_changed", { userId: input.userId, sessionsClosed: closed });
    return {
      changed: {
        ok: true,
        sessionsClosed: closed,
        email: owner.email,
        name: owner.name,
        locale: owner.locale,
      },
      token,
    };
  });
}

// ── Auditoría ──────────────────────────────────────────────────────────────────────────

/**
 * Deja la fila de un cambio en la cuenta en cada espacio de la persona: la cuenta es una sola
 * para todos. Quien actúa es la persona misma. En la fila van su correo y cuántas sesiones se
 * cerraron; nunca un token, un identificador de sesión ni una contraseña.
 */
async function auditOwnAccount(
  tx: DatabaseExecutor,
  userId: string,
  action: "account.password_changed" | "account.sessions_closed",
  detail: { sessionsClosed: number; address: string | null },
): Promise<{ email: string; name: string; locale: string | null }> {
  const [owner] = await tx
    .select({ email: user.email, name: user.name, locale: user.locale })
    .from(user)
    .where(eq(user.id, userId));
  if (!owner) throw new Error("account owner not found");
  const memberships = await membershipsOf(tx, userId);
  for (const m of memberships) {
    await recordAudit(tx, {
      workspaceId: m.workspaceId,
      actorId: userId,
      action,
      entityType: "user",
      entityId: userId,
      before: null,
      after: { email: owner.email, sessionsClosed: detail.sessionsClosed },
      ip: detail.address,
    });
  }
  return {
    email: owner.email,
    name: owner.name,
    locale: owner.locale ?? memberships[0]?.locale ?? null,
  };
}

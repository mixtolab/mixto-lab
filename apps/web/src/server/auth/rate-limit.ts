/**
 * Límite de peticiones por ventana fija, para lo que no es "fallos seguidos": la vuelta del
 * proveedor de identidad y las pruebas de conexión (ADR 0125). Cuenta en `auth_throttle`
 * (Postgres, `countInWindow`), así que vale igual con varias instancias y en serverless: nada
 * depende de que las peticiones lleguen al mismo proceso.
 *
 * Una petición pasa por una lista de reglas, de la más personal a la más compartida. Cada regla
 * es una llave con su tope y su ventana:
 *
 * - Se cuentan todas antes de hacer lo que cuesta (abrir la red hacia el proveedor o la fuente),
 *   y en orden: si una rechaza, lo contado antes se descuenta, porque la petición no llegó a
 *   hacerse. Así una persona ya bloqueada no le gasta cupo a lo compartido, y una llave compartida
 *   agotada no le gasta cupo a la persona.
 * - Ningún cupo compartido cabe en el de una sola persona (la configuración lo exige): una
 *   persona no deja sin su salida a las demás.
 * - Rechazar no cuenta ni alarga el bloqueo: termina solo cuando cierra la ventana.
 */
import { createHash } from "node:crypto";
import type { AppConfig, Logger } from "@mixto/core";
import { countInWindow, type Database, pruneWindows, releaseInWindow } from "@mixto/db";
import type { ConnectionTestLimits, OidcCallbackLimits, OidcLimits } from "./policy";
import {
  AGENT_CALL_WINDOW_MS,
  AGENT_KEY_MAX_FAILURES_PER_ADDRESS,
  AGENT_KEY_WINDOW_MS,
  AGENT_UNKNOWN_TOOL_PER_MINUTE,
  CONNECTION_TEST_WINDOW_MS,
  LONGEST_THROTTLE_WINDOW_MS,
  OIDC_CALLBACK_WINDOW_MS,
  OIDC_FLOW_WINDOW_MS,
  OIDC_START_WINDOW_MS,
} from "./policy";

/** Qué llave rechazó. Sale en el registro de seguridad para que quien opera sepa por qué falla. */
export type RateLimitBy =
  | "flow"
  | "address"
  | "global"
  | "person"
  | "person_connection"
  | "connection"
  | "draft_person"
  | "workspace"
  | "agent_grant";

/** Las llaves que son de todos y no de una persona, una dirección o un flujo. */
const SHARED_BY: ReadonlySet<RateLimitBy> = new Set(["global", "connection", "workspace"]);

export function isSharedLimit(by: RateLimitBy): boolean {
  return SHARED_BY.has(by);
}

export type RateLimitScope =
  | "oidc_start"
  | "oidc_callback"
  | "connection_test"
  | "connection_draft"
  | "connection_write"
  | "agent_key"
  | "agent_call";

export interface RateRule {
  by: RateLimitBy;
  /** Quién gasta esta llave: no se escribe en el registro (puede ser la huella de un flujo). */
  subject: string;
  key: string;
  max: number;
  windowMs: number;
  /** Si el intento resultó bien, ¿se descuenta? Solo donde se cuentan los fallos. */
  refundOnSuccess: boolean;
}

export type Admission =
  | {
      ok: true;
      /** En qué ventana se contó cada regla, por si después hay que descontarla. */
      counted: readonly { by: RateLimitBy; key: string; windowStartedAt: Date }[];
      /** Descuenta las reglas que no cuentan lo que salió bien. No lanza: ver `admit`. */
      refundSuccess(): Promise<void>;
    }
  | { ok: false; by: RateLimitBy; subject: string; until: Date; retryAfterSeconds: number };

export interface AdmitOptions {
  db: Database;
  logger: Logger;
  now?: () => Date;
}

/**
 * Cuenta la petición contra cada regla, en orden. Devuelve cuál la rechazó y hasta cuándo, o un
 * descuento para las reglas que no cuentan lo que sale bien.
 *
 * Si la base falla mientras se cuenta, lanza: la petición no se hace. Un descuento que falla no
 * lanza (la petición ya se hizo y no hay nada que deshacer): deja la cuenta de más, que es el
 * lado seguro, y se avisa.
 */
export async function admit(options: AdmitOptions, rules: readonly RateRule[]): Promise<Admission> {
  const { db, logger } = options;
  const at = options.now?.();
  const counted: { rule: RateRule; windowStartedAt: Date }[] = [];

  const release = async (items: readonly { rule: RateRule; windowStartedAt: Date }[]) => {
    for (const { rule, windowStartedAt } of items) {
      try {
        await releaseInWindow(db, rule.key, rule, windowStartedAt);
      } catch (error) {
        logger.warn("auth.rate_limit_release_failed", { by: rule.by, error });
      }
    }
  };

  for (const rule of rules) {
    let state: Awaited<ReturnType<typeof countInWindow>>;
    try {
      state = await countInWindow(db, rule.key, rule, at);
    } catch (error) {
      // No se pudo contar: lo contado antes no debe quedar gastado por una petición que no corre.
      await release(counted);
      throw error;
    }
    if (state.blocked) {
      await release(counted);
      return {
        ok: false,
        by: rule.by,
        subject: rule.subject,
        until: state.until,
        // Cuánto falta lo resta la base, con la hora con que contó: el reloj de este proceso no
        // entra, así que un proceso con la hora corrida no manda a esperar de más ni de menos.
        retryAfterSeconds: Math.max(1, Math.ceil(state.retryAfterMs / 1000)),
      };
    }
    counted.push({ rule, windowStartedAt: state.windowStartedAt });
  }
  // De paso se borran las ventanas viejas, para que la tabla no crezca sin fin: una instalación
  // que entra solo con el proveedor nunca pasa por la limpieza de la entrada con contraseña. Se
  // cortan con la hora de la base, la misma con que se cuentan (`pruneWindows`): el reloj de este
  // proceso no decide qué ventana sigue vigente. Si falla, no importa: es limpieza.
  try {
    await pruneWindows(db, LONGEST_THROTTLE_WINDOW_MS, at);
  } catch (error) {
    logger.warn("auth.rate_limit_prune_failed", { error });
  }
  return {
    ok: true,
    counted: counted.map(({ rule, windowStartedAt }) => ({
      by: rule.by,
      key: rule.key,
      windowStartedAt,
    })),
    refundSuccess: () => release(counted.filter(({ rule }) => rule.refundOnSuccess)),
  };
}

/** Los topes de la entrada con el proveedor, de la configuración de la instalación. */
export function oidcLimitsFrom(
  config: Pick<
    AppConfig,
    | "OIDC_CALLBACK_MAX_PER_FLOW"
    | "OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS"
    | "OIDC_CALLBACK_MAX_FAILURES"
    | "OIDC_START_MAX_PER_ADDRESS"
  >,
): OidcLimits {
  return {
    perFlow: config.OIDC_CALLBACK_MAX_PER_FLOW,
    perAddress: config.OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS,
    global: config.OIDC_CALLBACK_MAX_FAILURES,
    startPerAddress: config.OIDC_START_MAX_PER_ADDRESS,
  };
}

/** Los topes de las pruebas de conexión, de la configuración de la instalación. */
export function connectionTestLimitsFrom(
  config: Pick<
    AppConfig,
    | "CONNECTION_TEST_MAX_PER_PERSON"
    | "CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION"
    | "CONNECTION_TEST_MAX_PER_CONNECTION"
    | "CONNECTION_DRAFT_MAX_PER_PERSON"
    | "CONNECTION_DRAFT_MAX_PER_WORKSPACE"
  >,
): ConnectionTestLimits {
  return {
    perPerson: config.CONNECTION_TEST_MAX_PER_PERSON,
    perPersonAndConnection: config.CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION,
    perConnection: config.CONNECTION_TEST_MAX_PER_CONNECTION,
    draftPerPerson: config.CONNECTION_DRAFT_MAX_PER_PERSON,
    draftPerWorkspace: config.CONNECTION_DRAFT_MAX_PER_WORKSPACE,
  };
}

// ── Las reglas de cada superficie ──────────────────────────────────────────────────────

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * La dirección con que se cuenta cuando la instalación dijo de qué cabecera sale
 * (`CLIENT_IP_HEADER`) y la petición no la trae (ADR 0133). Todas esas comparten una sola llave:
 * quitar la cabecera no deja a nadie sin límite. No es una dirección, así que no choca con ninguna.
 */
export const UNRESOLVED_ADDRESS = "sin-direccion";

/**
 * Con qué dirección se cuenta una petición: la suya; la compartida de las que no la traen, si la
 * instalación dijo de dónde sale; o ninguna, si no lo dijo (sin dirección en la que confiar, el
 * límite por dirección no corre).
 */
export function addressForLimit(address: string | null, trackAddress: boolean): string | null {
  if (address) return address;
  return trackAddress ? UNRESOLVED_ADDRESS : null;
}

/**
 * Inicio de la entrada con el proveedor, por dirección (ADR 0133). Cuenta cada inicio y se
 * descuenta cuando ese flujo termina en entrada (`refundOidcStart`): una oficina entera detrás de
 * una misma dirección entra a la vez; lo que se acota son los flujos que nadie termina.
 */
export function oidcStartRule(
  limits: Pick<OidcLimits, "startPerAddress">,
  address: string,
): RateRule {
  return {
    by: "address",
    subject: address,
    key: oidcStartKey(address),
    max: limits.startPerAddress,
    windowMs: OIDC_START_WINDOW_MS,
    refundOnSuccess: true,
  };
}

const oidcStartKey = (address: string) => `os:a:${address}`;

/**
 * Descuenta el inicio de un flujo que terminó en entrada. El inicio viaja sellado en la cookie del
 * flujo (su dirección y su ventana), así que se descuenta de la llave que lo contó aunque la vuelta
 * llegue por otra dirección.
 *
 * Una vez por flujo: la cookie se puede repetir y, con dos códigos para el mismo pedido, entrar dos
 * veces. La primera entrada gasta una llave de un solo uso del flujo; las siguientes la encuentran
 * gastada y no descuentan nada. Si la base falla, no descuenta (queda contado: el lado seguro) y
 * se avisa.
 */
export async function refundOidcStart(
  options: AdmitOptions,
  limits: Pick<OidcLimits, "startPerAddress">,
  input: { flowCookie: string; address: string; windowStartedAt: Date },
): Promise<void> {
  const { db, logger } = options;
  try {
    const once = await countInWindow(
      db,
      `os:r:${sha256(input.flowCookie)}`,
      { max: 1, windowMs: OIDC_FLOW_WINDOW_MS },
      options.now?.(),
    );
    if (once.blocked) return;
    await releaseInWindow(
      db,
      oidcStartKey(input.address),
      { max: limits.startPerAddress, windowMs: OIDC_START_WINDOW_MS },
      input.windowStartedAt,
    );
  } catch (error) {
    logger.warn("auth.rate_limit_release_failed", { by: "address", error });
  }
}

/**
 * Vuelta del proveedor. De lo más acotado a lo más compartido, al revés de cómo gastan: primero
 * la llave de todos, porque es la que acota cuántas filas nuevas puede crear quien inventa flujos;
 * un rechazo posterior descuenta las anteriores.
 *
 * La llave del flujo cuenta todo, también lo que sale bien: la cookie sellada no se gasta en el
 * servidor y se puede repetir mientras vive. La dirección y la global cuentan solo lo que no
 * terminó en entrada: una oficina entera detrás de una misma dirección entrando a las nueve no se
 * bloquea a sí misma.
 */
export function oidcCallbackRules(
  limits: OidcCallbackLimits,
  request: { flowCookie: string; address: string | null },
): RateRule[] {
  const rules: RateRule[] = [
    {
      by: "global",
      subject: "all",
      key: "o:g",
      max: limits.global,
      windowMs: OIDC_CALLBACK_WINDOW_MS,
      refundOnSuccess: true,
    },
  ];
  if (request.address) {
    rules.push({
      by: "address",
      subject: request.address,
      key: `o:a:${request.address}`,
      max: limits.perAddress,
      windowMs: OIDC_CALLBACK_WINDOW_MS,
      refundOnSuccess: true,
    });
  }
  const flow = sha256(request.flowCookie);
  rules.push({
    by: "flow",
    subject: flow,
    key: `o:f:${flow}`,
    max: limits.perFlow,
    windowMs: OIDC_FLOW_WINDOW_MS,
    refundOnSuccess: false,
  });
  return rules;
}

/**
 * Probar una conexión guardada: primero lo que cubre a la persona entera (todas sus pruebas,
 * guardadas y borradores), después lo suyo con esa conexión, al final lo de todos con ella.
 * Se cuenta todo, salga bien o mal: un acierto no reinicia nada.
 */
export function savedTestRules(
  limits: ConnectionTestLimits,
  who: { userId: string; connectionId: string },
): RateRule[] {
  return [
    personRule(limits, who.userId),
    {
      by: "person_connection",
      subject: `${who.userId}:${who.connectionId}`,
      key: `ct:pc:${who.userId}:${who.connectionId}`,
      max: limits.perPersonAndConnection,
      windowMs: CONNECTION_TEST_WINDOW_MS,
      refundOnSuccess: false,
    },
    {
      by: "connection",
      subject: who.connectionId,
      key: `ct:c:${who.connectionId}`,
      max: limits.perConnection,
      windowMs: CONNECTION_TEST_WINDOW_MS,
      refundOnSuccess: false,
    },
  ];
}

/**
 * Probar datos que no se guardan. La llave de la persona de los borradores no lleva el espacio:
 * cambiar de espacio no la evade.
 */
export function draftTestRules(
  limits: ConnectionTestLimits,
  who: { userId: string; workspaceId: string },
): RateRule[] {
  return [
    personRule(limits, who.userId),
    {
      by: "draft_person",
      subject: who.userId,
      key: `cd:p:${who.userId}`,
      max: limits.draftPerPerson,
      windowMs: CONNECTION_TEST_WINDOW_MS,
      refundOnSuccess: false,
    },
    {
      by: "workspace",
      subject: who.workspaceId,
      key: `cd:w:${who.workspaceId}`,
      max: limits.draftPerWorkspace,
      windowMs: CONNECTION_TEST_WINDOW_MS,
      refundOnSuccess: false,
    },
  ];
}

/**
 * Una conexión nueva todavía no tiene número: cuenta solo en lo que cubre a la persona entera,
 * junto con sus pruebas (ADR 0244). Así, crear una conexión por destino no la saca del tope.
 */
export function createRules(limits: ConnectionTestLimits, who: { userId: string }): RateRule[] {
  return [personRule(limits, who.userId)];
}

/**
 * La puerta de los agentes, por dirección (ADR 0262). Se cuentan solo las llaves que no valen,
 * después de buscarlas: una que vale no pasa por aquí.
 */
export function agentKeyRule(address: string): RateRule {
  return {
    by: "address",
    subject: address,
    key: `ak:a:${address}`,
    max: AGENT_KEY_MAX_FAILURES_PER_ADDRESS,
    windowMs: AGENT_KEY_WINDOW_MS,
    refundOnSuccess: false,
  };
}

/**
 * Una llamada a una herramienta, por llave y herramienta, con el tope que declara la herramienta.
 * `tool` es un nombre del registro o nulo: lo que escribe un agente no crea filas nuevas.
 */
export function agentCallRule(call: {
  grantId: string;
  tool: string | null;
  perMinute: number | null;
}): RateRule {
  return {
    by: "agent_grant",
    subject: call.grantId,
    key: `at:${call.grantId}:${call.tool ?? "?"}`,
    max: call.perMinute ?? AGENT_UNKNOWN_TOOL_PER_MINUTE,
    windowMs: AGENT_CALL_WINDOW_MS,
    refundOnSuccess: false,
  };
}

function personRule(limits: ConnectionTestLimits, userId: string): RateRule {
  return {
    by: "person",
    subject: userId,
    key: `ct:u:${userId}`,
    max: limits.perPerson,
    windowMs: CONNECTION_TEST_WINDOW_MS,
    refundOnSuccess: false,
  };
}

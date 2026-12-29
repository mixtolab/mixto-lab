/**
 * El registro de seguridad: quién entró, quién salió, quién falló al entrar y a quién se le negó
 * un permiso (SR-07, ADR 0122). Es un registro técnico, una línea por evento; no es `audit_log`,
 * que anota cambios de datos.
 *
 * Tres reglas, las tres con prueba:
 * - **Nunca un secreto.** Cada evento se arma con una lista cerrada de campos que salen de la
 *   sesión, de la decisión de permisos y de la ruta; jamás del cuerpo de la petición. El correo
 *   que escribe quien falla no se anota, ni su huella: solo el id de la cuenta si existe.
 * - **Un solo punto por evento.** Las rutas y las acciones llaman a las funciones de aquí; quien
 *   las llama no arma líneas de seguridad por su cuenta.
 * - **Volumen acotado.** Quien prueba miles de contraseñas o tantea miles de rutas no llena el
 *   disco ni tapa los demás eventos: cada evento tiene su tope por ventana, por sujeto y en total
 *   (`SECURITY_LOG_LIMITS`). Lo que pasa del tope se cuenta y sale en una línea de resumen.
 */
import { isAppError, isUuid, type Logger } from "@mixto/core";
import { REQUEST_ID_HEADER, REQUEST_PATH_HEADER } from "../request-guard";
import { pathForLog } from "./paths";
import {
  SECURITY_LOG_LIMITS,
  SECURITY_LOG_MAX_SUBJECTS,
  SECURITY_LOG_WINDOW_MS,
  type SecurityLogLimit,
} from "./policy";
import { isSharedLimit, type RateLimitBy, type RateLimitScope } from "./rate-limit";

export type SecurityEventName = keyof typeof SECURITY_LOG_LIMITS;

/** De dónde llegó la petición, tal como puede ir al registro. */
export interface RequestInfo {
  requestId?: string | undefined;
  /** La ruta, sin parámetros de la dirección y con los tokens de un solo uso tapados. */
  route?: string | undefined;
  method?: string | undefined;
  /** Solo si la instalación dijo de qué cabecera sale la dirección. */
  address?: string | null | undefined;
}

export type AddressOf = (headers: Headers) => string | null;

export type SignInMethod = "password" | "session_start";
export type DeniedVia = "api" | "action" | "page" | "agent";

export interface DeniedEvent extends RequestInfo {
  via: DeniedVia;
  userId?: string | null | undefined;
  workspaceId?: string | undefined;
  slug?: string | undefined;
  /** El permiso o la acción que se negó. */
  action?: string | undefined;
  /** El motivo de la decisión de permisos. */
  reason?: string | undefined;
}

/** Una petición que el límite de peticiones rechazó (ADR 0125). */
export interface RateLimitedEvent {
  scope: RateLimitScope;
  /** Qué llave se agotó. `global`, `connection` y `workspace` son de todos, no de una persona. */
  by: RateLimitBy;
  /** Hasta cuándo no cabe. */
  until: Date;
  /**
   * Quién gastó la llave (la huella de un flujo, una dirección, un id). Reparte el cupo del
   * registro y no se escribe: la huella de una cookie no tiene por qué quedar en un archivo.
   */
  subject: string;
  userId?: string | undefined;
  workspaceId?: string | undefined;
  connectionId?: string | undefined;
}

/** La marca con que `pathForLog` tapa el token de una ruta de un solo uso. */
const TOKEN_MARK = "[token]";
const MAX_ROUTE_LENGTH = 200;
const MAX_SEGMENT_LENGTH = 64;
const SAFE_SEGMENT = /^[A-Za-z0-9._~-]+$/;
/** Un código de permiso o de motivo: letras, números y unos signos. Un texto libre no pasa. */
const SAFE_CODE = /^[A-Za-z0-9._:-]{1,80}$/;
const OVERFLOW_SUBJECT = "\u0000overflow";
/** Cuánto de un mensaje de la librería se usa para repartir su cupo. */
const MAX_LIBRARY_SUBJECT_LENGTH = 120;

/**
 * La ruta tal como va al registro: las rutas de un solo uso con su token tapado (`pathForLog`) y,
 * de lo que queda, un segmento que no tiene forma de identificador o de nombre (largo o con
 * signos) se reemplaza por una marca. Quien escribe en una dirección algo que no es una ruta no
 * lo deja en el registro.
 */
export function routeForLog(pathname: string): string {
  const path = pathForLog(pathname.split(/[?#]/, 1)[0] ?? "");
  const safe = path
    .split("/")
    .map((part) =>
      part === "" ||
      part === TOKEN_MARK ||
      (part.length <= MAX_SEGMENT_LENGTH && SAFE_SEGMENT.test(part))
        ? part
        : "[x]",
    )
    .join("/");
  return safe.length > MAX_ROUTE_LENGTH ? `${safe.slice(0, MAX_ROUTE_LENGTH)}…` : safe;
}

/**
 * De dónde llegó una petición: su identificador, su ruta y su dirección. De una petición se toma
 * la ruta de su dirección; de unas cabeceras solas (una acción del servidor), la que puso el paso
 * previo (`proxy.ts`), que nadie de afuera puede dictar.
 */
export function requestInfoFrom(
  source: Request | Headers,
  addressOf?: AddressOf,
  method?: string,
): RequestInfo {
  const headers = source instanceof Request ? source.headers : source;
  const path = source instanceof Request ? new URL(source.url).pathname : null;
  const route = path ?? headers.get(REQUEST_PATH_HEADER);
  return {
    requestId: headers.get(REQUEST_ID_HEADER) ?? undefined,
    route: route === null ? undefined : routeForLog(route),
    method: method ?? (source instanceof Request ? source.method : undefined),
    address: addressOf ? addressOf(headers) : null,
  };
}

/** Los campos de una línea, sin los que no vienen. */
function compact(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined && value !== null),
  );
}

function requestFields(request: RequestInfo): Record<string, unknown> {
  return {
    requestId: request.requestId,
    route: request.route,
    httpMethod: request.method,
    address: request.address,
  };
}

interface Window {
  startedAt: number;
  subjects: Map<string, number>;
  written: number;
  bySubject: number;
  byGlobal: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface SecurityLogOptions {
  logger: Logger;
  now?: () => Date;
  /**
   * Si al primer suprimido se agenda el resumen de la ventana. Sin esto, el resumen sale con el
   * siguiente evento de ese nombre o con `flush`. Por defecto sí.
   */
  timers?: boolean;
  limits?: Readonly<Record<SecurityEventName, SecurityLogLimit>>;
  windowMs?: number;
  maxSubjects?: number;
}

/** A real origin is scheme, host and port: this is plenty. */
const MAX_ORIGIN_LENGTH = 200;

export function createSecurityLog(options: SecurityLogOptions) {
  const { logger } = options;
  const clock = options.now ?? (() => new Date());
  const timers = options.timers ?? true;
  const limits = options.limits ?? SECURITY_LOG_LIMITS;
  const windowMs = options.windowMs ?? SECURITY_LOG_WINDOW_MS;
  const maxSubjects = options.maxSubjects ?? SECURITY_LOG_MAX_SUBJECTS;
  const windows = new Map<SecurityEventName, Window>();
  const seenErrors = new WeakSet<object>();

  function summarize(event: SecurityEventName, window: Window): void {
    if (window.timer) clearTimeout(window.timer);
    const suppressed = window.bySubject + window.byGlobal;
    if (suppressed === 0) return;
    logger.warn("security_log.summary", {
      event,
      windowStartedAt: new Date(window.startedAt).toISOString(),
      windowMs,
      written: window.written,
      suppressed,
      suppressedBySubject: window.bySubject,
      suppressedByGlobal: window.byGlobal,
    });
  }

  /** Cierra las ventanas que ya terminaron y escribe su resumen. */
  function flush(): void {
    const at = clock().getTime();
    for (const [event, window] of windows) {
      // Un reloj que retrocede no deja la ventana congelada: se cierra igual.
      const elapsed = at - window.startedAt;
      if (elapsed >= 0 && elapsed < windowMs) continue;
      windows.delete(event);
      summarize(event, window);
    }
  }

  /** Si esta línea cabe en el cupo de su evento y de su sujeto. Lo que no cabe se cuenta. */
  function admit(event: SecurityEventName, subject: string): boolean {
    flush();
    const at = clock().getTime();
    let window = windows.get(event);
    if (!window) {
      window = {
        startedAt: at,
        subjects: new Map(),
        written: 0,
        bySubject: 0,
        byGlobal: 0,
        timer: null,
      };
      windows.set(event, window);
    }
    const limit = limits[event];
    const key =
      window.subjects.has(subject) || window.subjects.size < maxSubjects
        ? subject
        : OVERFLOW_SUBJECT;
    const used = window.subjects.get(key) ?? 0;
    const cause =
      window.written >= limit.global ? "global" : used >= limit.perSubject ? "subject" : null;
    if (cause === null) {
      window.subjects.set(key, used + 1);
      window.written += 1;
      return true;
    }
    if (window.bySubject + window.byGlobal === 0) {
      logger.warn("security_log.limited", {
        event,
        cause,
        limit: cause === "global" ? limit.global : limit.perSubject,
        windowMs,
      });
      if (timers) {
        const timer = setTimeout(flush, Math.max(1, windowMs - (at - window.startedAt) + 1));
        timer.unref?.();
        window.timer = timer;
      }
    }
    if (cause === "global") window.byGlobal += 1;
    else window.bySubject += 1;
    return false;
  }

  function write(
    event: SecurityEventName,
    level: "debug" | "info" | "warn" | "error",
    subject: string,
    fields: Record<string, unknown>,
  ): void {
    if (!admit(event, subject)) return;
    logger[level](event, compact(fields));
  }

  /**
   * Un permiso negado. Es el único punto donde se escribe `authz.denied`. No descarta nada por su
   * cuenta: lo que no se escribe es porque pasó del cupo, y queda contado. Quien llama cuida de no
   * anotar dos veces lo mismo dentro de una petición (`registerDenied`, `./denied`).
   */
  function denied(event: DeniedEvent): void {
    write("authz.denied", "warn", event.userId ?? event.address ?? "anon", {
      via: event.via,
      userId: event.userId,
      workspaceId: event.workspaceId,
      slug: event.slug,
      action: event.action,
      reason: event.reason,
      ...requestFields(event),
    });
  }

  return {
    flush,

    /** Una entrada que funcionó. `method` dice por dónde: contraseña, o sesión abierta sin ella. */
    signedIn(event: { userId: string; method: SignInMethod }, request: RequestInfo): void {
      write("auth.signed_in", "info", event.userId, {
        userId: event.userId,
        method: event.method,
        ...requestFields(request),
      });
    },

    signedOut(event: { userId: string }, request: RequestInfo): void {
      write("auth.signed_out", "info", event.userId, {
        userId: event.userId,
        ...requestFields(request),
      });
    },

    /**
     * Un intento que no entró. `userId` es la cuenta del correo escrito, solo si existe; el correo
     * mismo nunca se anota. Un intento bloqueado por demasiados fallos va en `signInBlocked`.
     */
    signInFailed(
      event: { reason: "invalid_credentials" | "session_superseded"; userId: string | null },
      request: RequestInfo,
    ): void {
      write("auth.sign_in_failed", "warn", event.userId ?? request.address ?? "anon", {
        reason: event.reason,
        known: event.userId !== null,
        userId: event.userId,
        ...requestFields(request),
      });
    },

    /**
     * Un intento que el límite de fallos rechazó. `subject` distingue a quién se bloquea (la huella
     * del correo o la dirección); se usa solo para el cupo, nunca se escribe. Con `by: "queue"`, lo
     * rechazó la fila de contraseñas llena del proceso (ADR 0133): no tiene hasta cuándo.
     */
    signInBlocked(
      event:
        | { by: "email" | "address"; until: Date; subject: string }
        | { by: "queue"; subject: string },
      request: RequestInfo,
    ): void {
      write("auth.sign_in_blocked", "warn", `${event.by}:${event.subject}`, {
        by: event.by,
        until: "until" in event ? event.until : undefined,
        requestId: request.requestId,
      });
    },

    /**
     * La instalación pidió limitar por dirección y la petición no la trae. Todas comparten un
     * solo cupo: quien manda miles de intentos sin dirección no deja una línea por cada uno.
     */
    addressUnresolved(request: RequestInfo): void {
      write("auth.address_unresolved", "warn", "all", { requestId: request.requestId });
    },

    /**
     * Lo que dice la librería de sesiones. Cada mensaje tiene su cupo: en cada intento fallido
     * ella escribe el suyo ("User not found", "Invalid password"), y sin tope quien prueba miles
     * de contraseñas dejaría miles de líneas aunque `auth.sign_in_failed` esté acotado.
     */
    library(
      level: "debug" | "info" | "warn" | "error",
      message: string,
      details: readonly unknown[],
    ): void {
      write(
        "auth.library",
        level,
        message.slice(0, MAX_LIBRARY_SUBJECT_LENGTH),
        details.length > 0 ? { message, details } : { message },
      );
    },

    /**
     * Una petición que el límite de peticiones rechazó: la vuelta del proveedor o una prueba de
     * conexión (ADR 0125). Las llaves compartidas (`by` `global`, `connection`, `workspace`) van en
     * su propio evento, con su propio cupo: una rociada de llaves personales no tapa el aviso de
     * que se agotó lo de todos, que es lo que explica por qué falla la entrada a quien opera.
     *
     * `connectionId` pasa solo si tiene forma de identificador: en un borrador lo escribe quien
     * pide, y un texto libre no llega al registro (la lista cerrada de campos del ADR 0122).
     */
    rateLimited(event: RateLimitedEvent, request: RequestInfo): void {
      write(
        isSharedLimit(event.by) ? "request.rate_limited_shared" : "request.rate_limited",
        "warn",
        `${event.scope}:${event.by}:${event.subject}`,
        {
          scope: event.scope,
          by: event.by,
          until: event.until,
          userId: event.userId,
          workspaceId: event.workspaceId,
          connectionId: isUuid(event.connectionId) ? event.connectionId : undefined,
          ...requestFields(request),
        },
      );
    },

    denied,

    /** A write that came from another site. `origin` is clipped: the caller writes it. */
    crossSiteRejected(event: {
      requestId: string;
      method: string;
      path: string;
      origin: string | null;
    }): void {
      write("request.cross_site_rejected", "warn", "all", {
        requestId: event.requestId,
        method: event.method,
        path: event.path,
        origin: event.origin?.slice(0, MAX_ORIGIN_LENGTH),
      });
    },

    /** Un intento de entrar por la puerta de los agentes con una llave que no vale (ADR 0262). */
    agentKeyRejected(request: RequestInfo): void {
      write("auth.agent_key_rejected", "warn", request.address ?? "anon", requestFields(request));
    },

    /**
     * Anota el error si es un `403`, y solo una vez por error: si el mismo error pasa por dos
     * fronteras (una acción que llama a una ruta), queda una sola línea. Cualquier otro error se
     * ignora, así que es seguro llamarla desde cualquier `catch`.
     */
    registerDenied(error: unknown, context: Omit<DeniedEvent, "action" | "reason">): void {
      if (!isAppError(error) || error.code !== "forbidden") return;
      if (seenErrors.has(error)) return;
      seenErrors.add(error);
      const { action, reason } = error.details;
      denied({
        ...context,
        action: typeof action === "string" && SAFE_CODE.test(action) ? action : undefined,
        reason: typeof reason === "string" && SAFE_CODE.test(reason) ? reason : undefined,
      });
    },
  };
}

export type SecurityLog = ReturnType<typeof createSecurityLog>;

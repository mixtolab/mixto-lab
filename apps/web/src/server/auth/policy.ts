/**
 * Reglas de la autenticación en un solo lugar. Los números son valores de partida (ver el ADR
 * 0007); cambiarlos no exige tocar nada más.
 */
import type { ThrottlePolicy } from "@mixto/db";

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

const MINUTE = 60_000;
const DAY = 24 * 60 * 60;

/** Diez fallos seguidos con el mismo correo bloquean el siguiente intento por un rato. */
export const EMAIL_THROTTLE: ThrottlePolicy = {
  maxFailures: 10,
  windowMs: 15 * MINUTE,
  lockMs: 15 * MINUTE,
};

/**
 * Límite más holgado por dirección de origen, para quien prueba muchos correos distintos.
 * Solo corre si la instalación dice de qué cabecera sale la dirección (CLIENT_IP_HEADER).
 */
export const ADDRESS_THROTTLE: ThrottlePolicy = {
  maxFailures: 30,
  windowMs: 15 * MINUTE,
  lockMs: 15 * MINUTE,
};

/** Un enlace para elegir otra contraseña sirve una vez y vence a los 30 minutos. */
export const PASSWORD_RESET_TTL_MS = 30 * MINUTE;

/**
 * Pedidos de recuperación por correo: tres seguidos para un mismo correo frenan el siguiente
 * durante una hora. Se cuenta todo pedido, exista o no la cuenta, para que el freno no delate
 * nada y para que nadie use la recuperación para llenarle la casilla a otra persona.
 */
export const RESET_REQUEST_EMAIL_THROTTLE: ThrottlePolicy = {
  maxFailures: 3,
  windowMs: 60 * MINUTE,
  lockMs: 60 * MINUTE,
};

/** Tope por dirección de origen, para quien pide la recuperación de muchos correos distintos. */
export const RESET_REQUEST_ADDRESS_THROTTLE: ThrottlePolicy = {
  maxFailures: 20,
  windowMs: 60 * MINUTE,
  lockMs: 60 * MINUTE,
};

/**
 * Probar quién se es desde una sesión abierta: escribir la contraseña para volver a identificarse
 * o para cambiarla (ADR 0117). Cuenta en una clave de esa sesión, no en la del correo ni en la de la
 * dirección: los fallos que cualquiera provoca en la pantalla de entrada no le cierran esta salida
 * al dueño. Diez fallos entre las dos cosas bloquean las dos en esa sesión por un rato.
 */
export const SESSION_PROOF_THROTTLE: ThrottlePolicy = {
  maxFailures: 10,
  windowMs: 15 * MINUTE,
  lockMs: 15 * MINUTE,
};

/**
 * Ventanas del límite de peticiones (ADR 0125). Son constantes y solo los topes se
 * configuran: la limpieza de `auth_throttle` corta a `LONGEST_THROTTLE_WINDOW_MS`, y una ventana
 * configurable más larga que ese corte perdería su cuenta antes de cerrar.
 */
/** Cuántas veces se puede volver con la misma cookie de flujo: la cookie vive diez minutos. */
export const OIDC_FLOW_WINDOW_MS = 10 * MINUTE;
/** Ventana de las vueltas del proveedor que no terminaron en entrada, por dirección y en total. */
export const OIDC_CALLBACK_WINDOW_MS = 15 * MINUTE;
/**
 * Ventana de los inicios de la entrada con el proveedor que no terminaron en entrada, por dirección
 * (ADR 0133).
 */
export const OIDC_START_WINDOW_MS = 15 * MINUTE;
/** Ventana de todas las pruebas de conexión, guardadas o borradores. */
export const CONNECTION_TEST_WINDOW_MS = 60 * MINUTE;
/**
 * La puerta de los agentes (ADR 0262): ventana y tope de los intentos con una llave que no vale,
 * por dirección. Una llave no se adivina (32 bytes al azar): el tope cuida la base y el registro.
 */
export const AGENT_KEY_WINDOW_MS = 15 * MINUTE;
export const AGENT_KEY_MAX_FAILURES_PER_ADDRESS = 100;
/** Las llamadas a una herramienta se cuentan por minuto. */
export const AGENT_CALL_WINDOW_MS = MINUTE;
/** Cuántas veces por minuto puede una llave nombrar una herramienta que no existe. */
export const AGENT_UNKNOWN_TOOL_PER_MINUTE = 10;

/**
 * Topes de la vuelta del proveedor de identidad (ADR 0125). Se cuenta justo antes de la primera
 * llamada al proveedor (ADR 0133): lo que la librería rechaza antes de llamar no gasta nada.
 */
export interface OidcCallbackLimits {
  /** Veces que sirve una misma cookie de flujo, entre buenas y malas. */
  perFlow: number;
  /** Vueltas que no terminaron en entrada, por dirección de origen (solo con `CLIENT_IP_HEADER`). */
  perAddress: number;
  /** Vueltas que no terminaron en entrada, de todos. Mayor que `perAddress`. */
  global: number;
}

/**
 * Los topes de la entrada con el proveedor: los de la vuelta y el del inicio (ADR 0133). El inicio
 * no tiene tope de todos: uno así lo agotaría una sola fuente y nadie podría empezar a entrar.
 */
export interface OidcLimits extends OidcCallbackLimits {
  /**
   * Inicios que no terminaron en entrada, por dirección de origen. Sin dirección conocida no
   * corre; con `CLIENT_IP_HEADER` y una petición que no la trae, todas esas comparten una llave.
   */
  startPerAddress: number;
}

/**
 * Topes de las pruebas de conexión, por ventana (ADR 0125). Cada compartido es mayor que lo que
 * puede gastar una sola persona de él: nadie le deja a otro sin su salida.
 */
export interface ConnectionTestLimits {
  /** Toda prueba de una persona, de conexiones guardadas y de borradores, en todos sus espacios. */
  perPerson: number;
  /** Pruebas de una persona a una misma conexión guardada. */
  perPersonAndConnection: number;
  /** Pruebas de todos a una misma conexión guardada. Mayor que `perPersonAndConnection`. */
  perConnection: number;
  /** Borradores de una persona, en todos sus espacios. */
  draftPerPerson: number;
  /** Borradores de todo un espacio. Mayor que `draftPerPerson`. */
  draftPerWorkspace: number;
}

/**
 * La ventana más larga de todas las cuentas de `auth_throttle`. La limpieza de filas viejas
 * no borra nada más nuevo que esto, para no acortarle la cuenta a ninguna regla.
 */
export const LONGEST_THROTTLE_WINDOW_MS = Math.max(
  EMAIL_THROTTLE.windowMs,
  ADDRESS_THROTTLE.windowMs,
  SESSION_PROOF_THROTTLE.windowMs,
  RESET_REQUEST_EMAIL_THROTTLE.windowMs,
  RESET_REQUEST_ADDRESS_THROTTLE.windowMs,
  OIDC_FLOW_WINDOW_MS,
  OIDC_CALLBACK_WINDOW_MS,
  OIDC_START_WINDOW_MS,
  CONNECTION_TEST_WINDOW_MS,
  AGENT_KEY_WINDOW_MS,
  AGENT_CALL_WINDOW_MS,
);

/** La sesión dura siete días sin uso; con uso se renueva sola, a lo más una vez por día. */
export const SESSION_EXPIRES_IN_SECONDS = 7 * DAY;
export const SESSION_UPDATE_AGE_SECONDS = DAY;

/**
 * Ver y cerrar las sesiones propias pide que la sesión que pide haya vuelto a identificarse hace a
 * lo más esto (SA-15, ADR 0117): con la contraseña en la cuenta o con una identificación nueva en
 * el proveedor. Entrar no cuenta. Las dos puntas las mide la base con su hora.
 */
export const REAUTH_WINDOW_MS = 10 * MINUTE;

/** El correo se compara y se guarda sin espacios alrededor y en minúsculas. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Cuánto dura cada ventana del límite del registro de seguridad (`./security-log`, ADR 0122). */
export const SECURITY_LOG_WINDOW_MS = MINUTE;

/**
 * Cuántos sujetos distintos recuerda el límite a la vez. Pasado esto, los nuevos comparten una
 * sola cubeta común: la memoria no crece con quien tantea.
 */
export const SECURITY_LOG_MAX_SUBJECTS = 10_000;

/** Cuántas líneas con detalle deja un evento por ventana, por sujeto y en total. */
export interface SecurityLogLimit {
  readonly perSubject: number;
  readonly global: number;
}

/**
 * Los topes de cada evento del registro de seguridad, por proceso y por ventana. Cada evento tiene
 * los suyos: una rociada de uno no gasta el cupo de los demás. Lo que pasa del tope no se escribe
 * una por una: se cuenta y sale en la línea de resumen de la ventana.
 */
export const SECURITY_LOG_LIMITS = {
  "auth.signed_in": { perSubject: 10, global: 1000 },
  "auth.signed_out": { perSubject: 10, global: 1000 },
  "auth.sign_in_failed": { perSubject: 10, global: 200 },
  "auth.sign_in_blocked": { perSubject: 1, global: 100 },
  // Las dos que siguen salían una por intento de entrada, sin tope. El aviso de
  // dirección sin resolver comparte un solo cupo; la librería tiene uno por mensaje.
  "auth.address_unresolved": { perSubject: 10, global: 10 },
  "auth.library": { perSubject: 10, global: 100 },
  "authz.denied": { perSubject: 10, global: 200 },
  // A write sent from another site. The sender picks the `Origin` header, so there is a single
  // budget: changing it does not open new ones.
  "request.cross_site_rejected": { perSubject: 20, global: 20 },
  // Una llave de agente que no vale (ADR 0262). Nunca lleva la llave.
  "auth.agent_key_rejected": { perSubject: 10, global: 200 },
  // El límite de peticiones. Las llaves de una persona, una dirección o un flujo van en un
  // evento y las compartidas (la global de OIDC, la de una conexión, la de un espacio) en otro: una
  // rociada de llaves personales no tapa la línea que dice que se agotó lo compartido.
  "request.rate_limited": { perSubject: 1, global: 100 },
  "request.rate_limited_shared": { perSubject: 1, global: 100 },
} as const satisfies Record<string, SecurityLogLimit>;

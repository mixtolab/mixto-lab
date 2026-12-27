/**
 * Entrada con un proveedor de identidad (OIDC). El protocolo lo lleva una librería certificada;
 * aquí está lo que es de Mixto Lab: qué se le pide al proveedor, qué se le cree y a qué persona de
 * la app corresponde quien llega.
 *
 * - Flujo de código con PKCE, `state` y `nonce`. Los datos del flujo viajan sellados en una
 *   cookie de diez minutos, atada al navegador que lo empezó.
 * - Del proveedor se comprueba todo: firma, emisor, destinatario, vencimiento y `nonce`.
 * - La identidad de alguien es el par emisor y `sub`. El correo solo sirve la primera vez, para
 *   encontrar la cuenta, y solo si el proveedor lo declara verificado.
 * - No se crean cuentas: quien no tiene cuenta con ese correo no entra.
 * - No se guardan los tokens del proveedor: para entrar no hacen falta.
 * - Volver a identificarse desde la cuenta (SA-15, ADR 0117) es un flujo aparte: pide al proveedor
 *   una identificación nueva (`prompt=login`, `max_age=0`), exige que el token la demuestre
 *   (`auth_time`) y no abre otra sesión: marca la que lo pidió y le da un token nuevo.
 *
 * Este archivo no depende del marco web: recibe y devuelve textos. Las cookies y las
 * redirecciones las ponen la ruta y las acciones que lo usan.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  type AppConfig,
  brandErrorClass,
  hasErrorBrand,
  type Logger,
  type SecretBox,
} from "@mixto/core";
import { account, type Database, user } from "@mixto/db";
import { and, eq } from "drizzle-orm";
import * as client from "openid-client";
import { markIdentified } from "./account";
import { ACCOUNT_PATH, safeReturnPath } from "./paths";
import { normalizeEmail, type OidcLimits, REAUTH_WINDOW_MS } from "./policy";
import {
  type Admission,
  addressForLimit,
  admit,
  oidcCallbackRules,
  oidcStartRule,
  refundOidcStart,
} from "./rate-limit";
import type { RequestInfo, SecurityLog } from "./security-log";
import type { AuthService, SignInResult, WithHeaders } from "./service";
import { CREDENTIAL_PROVIDER, OIDC_PROVIDER_PREFIX } from "./users";

/** Ruta a la que el proveedor devuelve a la persona. Hay que registrarla en el proveedor. */
export const OIDC_CALLBACK_PATH = "/api/auth/oidc/callback";
/** Cuánto dura un flujo empezado, y cuánto se espera la contraseña para enlazar. */
export const OIDC_FLOW_TTL_MS = 10 * 60_000;
/** Cada cuánto se vuelve a leer la descripción del proveedor. */
const DISCOVERY_TTL_MS = 60 * 60_000;

/** La marca de un `OidcRateLimitedError`, la misma en cada copia de este módulo (ver `AppError`). */
const RATE_LIMITED_BRAND = Symbol.for("mixto.auth.OidcRateLimitedError");

/**
 * El límite no dejó empezar la entrada (ADR 0133): esta dirección tiene demasiados inicios que no
 * terminaron en entrada. No se habló con el proveedor ni se dejó ninguna cookie.
 *
 * Se reconoce por su marca y no por la identidad de la clase. El flujo es uno por proceso y lo arma
 * la copia de este módulo que primero lo pide (casi siempre la de la pantalla de entrada), pero
 * quien atrapa el rechazo es la ruta del inicio, que trae su propia copia. Sin la marca, la ruta lo
 * tomaría por "el proveedor no responde": otro aviso para la persona y un error en el registro.
 */
export class OidcRateLimitedError extends Error {
  /**
   * `instanceof OidcRateLimitedError` mira la marca, así vale entre copias del módulo. La clase no tiene
   * hijas: una hija heredaría esta misma pregunta y tendría que declarar su propia marca.
   */
  static override [Symbol.hasInstance](value: unknown): boolean {
    return hasErrorBrand(value, RATE_LIMITED_BRAND);
  }

  constructor(readonly retryAfterSeconds: number) {
    super("too many unfinished sign-in starts from this address");
    this.name = "OidcRateLimitedError";
  }
}

brandErrorClass(OidcRateLimitedError.prototype, RATE_LIMITED_BRAND);

/** El límite no dejó llegar al proveedor. Lo lanza la llamada que iba a salir, desde adentro. */
class ProviderCallRefused extends Error {
  constructor() {
    super("the rate limit refused the call to the provider");
    this.name = "ProviderCallRefused";
  }
}

/**
 * Lo que una vuelta tiene que pasar antes de su primera llamada al proveedor (ADR 0133). Cuenta la
 * vuelta una sola vez, aunque la librería haga varias llamadas (canje, llaves, datos de la persona).
 */
interface ProviderGate {
  pass(): Promise<void>;
}

/**
 * La vuelta en curso, para la llamada que sale desde adentro de la librería. Cada vuelta corre
 * dentro de la suya (`run`), así que dos vueltas a la vez nunca se confunden.
 */
const providerCalls = new AsyncLocalStorage<ProviderGate>();

/**
 * Toda llamada al proveedor que hace la librería con la descripción ya leída (canje del código,
 * llaves, datos de la persona) pasa por aquí: dentro de una vuelta, primero se cuenta. Lo que la
 * librería rechaza antes (un `state` o un `iss` que no calzan, un error que trae la vuelta) nunca
 * llega aquí y no gasta nada. Leer la descripción no pasa por aquí: tiene su propio guardado.
 */
async function gatedFetch(url: string, options: client.CustomFetchOptions): Promise<Response> {
  await providerCalls.getStore()?.pass();
  const { body, ...rest } = options;
  if (body === undefined) return fetch(url, rest);
  // Los bytes se copian a un `Uint8Array` propio: es el tipo que `fetch` declara aceptar.
  return fetch(url, { ...rest, body: body instanceof Uint8Array ? new Uint8Array(body) : body });
}
const PROVIDER_TIMEOUT_SECONDS = 10;
const SUB_MAX_LENGTH = 255;

const FLOW_CONTEXT = "oidc-flow";
const LINK_CONTEXT = "oidc-link";

export interface OidcSettings {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Nombre para el botón de entrada, si la instalación puso uno. */
  name: string | null;
  scopes: string;
}

export type OidcConfig = Pick<
  AppConfig,
  "OIDC_ISSUER" | "OIDC_CLIENT_ID" | "OIDC_CLIENT_SECRET" | "OIDC_NAME" | "OIDC_SCOPES"
>;

/** Los datos del proveedor, o nulo si la instalación no configuró uno. */
export function oidcSettingsFrom(config: OidcConfig): OidcSettings | null {
  const {
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: clientId,
    OIDC_CLIENT_SECRET: clientSecret,
  } = config;
  if (!issuer || !clientId || !clientSecret) return null;
  return {
    issuer,
    clientId,
    clientSecret,
    name: config.OIDC_NAME ?? null,
    scopes: config.OIDC_SCOPES,
  };
}

/**
 * Nombre con el que se guarda la cuenta enlazada. Lleva el emisor: si la instalación cambia de
 * proveedor, un `sub` del nuevo no se confunde con el mismo `sub` del anterior.
 */
export function oidcProviderId(issuer: string): string {
  return `${OIDC_PROVIDER_PREFIX}${issuer}`;
}

/** Por qué no se dejó entrar. Sale en el registro; a la persona se le dice menos. */
export type OidcRejection =
  /** No hay flujo empezado en este navegador, venció o no coincide con la respuesta. */
  | "flow_invalid"
  /** El proveedor devolvió un error, por ejemplo porque la persona canceló. */
  | "provider_denied"
  /** No se pudo hablar con el proveedor o su respuesta no pasó las comprobaciones. */
  | "provider_error"
  /** El proveedor no entregó un correo. */
  | "no_email"
  /** El correo trae una letra que, en minúsculas, se confunde con otra: no sirve para enlazar. */
  | "email_ambiguous"
  /** El proveedor no declara verificado el correo. */
  | "email_unverified"
  /** No hay cuenta con ese correo. */
  | "no_account"
  /**
   * La cuenta ya tiene enlazada otra identidad de este mismo proveedor y no tiene contraseña
   * con la que confirmar que es la misma persona.
   */
  | "identity_conflict"
  /**
   * Al volver a identificarse: el proveedor respondió por una identidad que no es la enlazada a
   * quien lo pidió (otra persona, o una identidad sin enlazar).
   */
  | "reauth_other_person"
  /**
   * Al volver a identificarse: el token no demuestra una identificación nueva (sin `auth_time`, o
   * con un `auth_time` posterior a su propia emisión).
   */
  | "reauth_unproven"
  /** Al volver a identificarse: el proveedor dice que la persona se identificó hace demasiado. */
  | "reauth_stale"
  /**
   * Al volver a identificarse: la sesión que lo pidió ya no es la de este navegador, o ya no
   * existe.
   */
  | "reauth_session_changed"
  /**
   * El límite de vueltas (ADR 0125) no dejó llegar al proveedor: esta cookie de flujo, esta
   * dirección o todas las vueltas juntas pasaron su tope. La vuelta no hizo ninguna llamada.
   */
  | "rate_limited";

export type OidcOutcome =
  /** Entra. `linked` dice si la cuenta se enlazó en este paso. */
  | { kind: "signed_in"; userId: string; next: string; linked: boolean }
  /**
   * Hay cuenta con ese correo, pero falta comprobar que quien llega es su dueño: la app nunca
   * comprobó ese correo, o la cuenta ya tiene otra identidad de este proveedor. Antes de
   * enlazar se pide la contraseña, una sola vez.
   */
  | { kind: "confirm_password"; linkCookie: string; next: string }
  /**
   * Volvió a identificarse: el proveedor demostró una identificación nueva de la misma persona,
   * hace `ageSeconds` según su propio reloj. Falta marcar la sesión (`reidentify`).
   */
  | { kind: "reidentified"; userId: string; sessionId: string; ageSeconds: number; next: string }
  /** `reauth` dice que el flujo era para volver a identificarse: la persona vuelve a su cuenta. */
  | { kind: "rejected"; reason: OidcRejection; next: string; reauth?: true };

export interface PendingLink {
  email: string;
  next: string;
}

export type ConfirmLinkResult =
  | { ok: true; userId: string; next: string }
  | { ok: false; reason: "expired" }
  | Exclude<SignInResult, { ok: true }>;

/** Quién empezó un flujo para volver a identificarse: la persona y la sesión que se marcará. */
export interface ReauthRequest {
  userId: string;
  sessionId: string;
}

/** Dónde se contó el inicio de un flujo, para descontarlo si termina en entrada (ADR 0133). */
interface FlowStart {
  /** La dirección con que se contó (o la compartida de las que no traen ninguna). */
  address: string;
  /** El comienzo de la ventana en que se contó, en milisegundos. */
  windowStartedAt: number;
}

interface FlowState {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  exp: number;
  /**
   * Solo si el inicio se contó por dirección. Va sellado con lo demás. Una cookie sin este campo
   * (de antes de este cambio, o de una instalación sin dirección) no descuenta nada.
   */
  start?: FlowStart;
  /**
   * Solo en un flujo para volver a identificarse. Va sellado con lo demás: no se puede agregar ni
   * cambiar desde el navegador. Una cookie sin este campo es siempre una entrada normal.
   */
  reauth?: ReauthRequest;
}

interface LinkState {
  providerId: string;
  sub: string;
  userId: string;
  email: string;
  next: string;
  exp: number;
}

export interface OidcDeps {
  db: Database;
  settings: OidcSettings;
  appUrl: string;
  /** Sella los datos de paso que viajan en cookies. Ver `./flow-box`. */
  flowBox: SecretBox;
  logger: Logger;
  /**
   * Topes de la vuelta del proveedor (ADR 0125) y del inicio (ADR 0133). Obligatorios: olvidarlos
   * sería quedar sin límite. Ninguna vuelta llega al proveedor sin contarse antes.
   */
  limits: OidcLimits;
  /**
   * Si la instalación dijo de qué cabecera sale la dirección (`CLIENT_IP_HEADER`). Con eso, una
   * petición que no la trae se cuenta en una llave compartida, en vez de quedar sin límite.
   */
  trackAddress: boolean;
  /** Cuánto se guarda un fallo al leer la descripción del proveedor, en milisegundos. */
  discoveryRetryMs: number;
  /** Donde se anota lo que el límite rechaza (ADR 0122). */
  securityLog: SecurityLog;
  now?: () => Date;
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function isReauthRequest(value: unknown): value is ReauthRequest {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return isText(v.userId) && isText(v.sessionId);
}

function isFlowStart(value: unknown): value is FlowStart {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return isText(v.address) && Number.isFinite(v.windowStartedAt);
}

function isFlowState(value: unknown): value is FlowState {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    isText(v.state) &&
    isText(v.nonce) &&
    isText(v.verifier) &&
    isText(v.next) &&
    typeof v.exp === "number" &&
    (v.reauth === undefined || isReauthRequest(v.reauth)) &&
    (v.start === undefined || isFlowStart(v.start))
  );
}

/** Lo más que puede haber pasado desde que la persona se identificó en el proveedor. */
const REAUTH_MAX_AGE_SECONDS = REAUTH_WINDOW_MS / 1000;

/**
 * Cuánto antes de emitir el token se identificó la persona, según el propio token: `iat` menos
 * `auth_time`, dos horas del mismo reloj, el del proveedor. Nunca se compara una hora del proveedor
 * con la de la app o la de la base. Que el token es de ahora no sale de ninguna hora: lleva el
 * `nonce` de este flujo, que nació hace a lo más `OIDC_FLOW_TTL_MS`.
 *
 * Nulo si el token no lo demuestra: sin `auth_time` (el estándar lo exige cuando se pidió
 * `max_age`), sin `iat`, o con un `auth_time` posterior a la emisión.
 */
export function identificationAge(claims: { auth_time?: unknown; iat?: unknown }): number | null {
  const { auth_time: authTime, iat } = claims;
  if (typeof authTime !== "number" || !Number.isFinite(authTime)) return null;
  if (typeof iat !== "number" || !Number.isFinite(iat)) return null;
  const age = iat - authTime;
  return age >= 0 ? age : null;
}

function isLinkState(value: unknown): value is LinkState {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    isText(v.providerId) &&
    isText(v.sub) &&
    isText(v.userId) &&
    isText(v.email) &&
    isText(v.next) &&
    typeof v.exp === "number"
  );
}

/**
 * Cómo se presenta la app ante el proveedor: con el método que el proveedor anuncia. Si no
 * anuncia ninguno, el estándar dice que es el secreto en la cabecera.
 */
function clientAuth(secret: string): client.ClientAuth {
  const basic = client.ClientSecretBasic(secret);
  const post = client.ClientSecretPost(secret);
  return (server, metadata, body, headers) => {
    const supported = server.token_endpoint_auth_methods_supported;
    const usePost =
      supported !== undefined &&
      !supported.includes("client_secret_basic") &&
      supported.includes("client_secret_post");
    (usePost ? post : basic)(server, metadata, body, headers);
  };
}

/** Forma de un código de error del estándar, como `access_denied`. */
const PROVIDER_ERROR_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * De un error de la librería se anota qué fue, nunca la respuesta entera del proveedor. El
 * código de error llega en la dirección de vuelta, que escribe quien quiera: solo se anota si
 * tiene la forma de un código.
 */
function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { name: "unknown" };
  const code = (error as { code?: unknown }).code;
  const provider = (error as { error?: unknown }).error;
  return {
    name: error.name,
    message: error.message,
    ...(typeof code === "string" ? { code } : {}),
    ...(typeof provider === "string"
      ? { providerError: PROVIDER_ERROR_CODE.test(provider) ? provider : "other" }
      : {}),
  };
}

/**
 * Dice si un correo trae alguna letra fuera del alfabeto básico que, al pasar a minúsculas,
 * queda igual a una letra básica. Dos correos distintos se compararían como el mismo, así que
 * un correo así no se usa para encontrar la cuenta.
 */
function foldsIntoBasicLetters(email: string): boolean {
  for (const char of email) {
    if ((char.codePointAt(0) ?? 0) < 0x80) continue;
    if (Array.from(char.toLowerCase()).every((lower) => (lower.codePointAt(0) ?? 0) < 0x80)) {
      return true;
    }
  }
  return false;
}

export function createOidc({
  db,
  settings,
  appUrl,
  flowBox,
  logger,
  limits,
  trackAddress,
  discoveryRetryMs,
  securityLog,
  now,
}: OidcDeps) {
  const clock = now ?? (() => new Date());
  const limitOptions = { db, logger, ...(now ? { now } : {}) };
  const redirectUri = new URL(OIDC_CALLBACK_PATH, appUrl).toString();
  const providerUrl = new URL(settings.issuer);
  /** La descripción guardada: desde cuándo y por cuánto vale (una hora; un fallo, un rato corto). */
  let discovered:
    | { at: number; ttlMs: number; configuration: Promise<client.Configuration> }
    | undefined;

  /**
   * La descripción del proveedor, leída de su dirección conocida. Se guarda una hora. Un fallo se
   * guarda `discoveryRetryMs`: mientras, quien empieza o vuelve recibe el mismo fallo sin
   * que se le pregunte de nuevo al proveedor. Las lecturas que llegan a la vez comparten una sola.
   */
  function configuration(): Promise<client.Configuration> {
    const at = clock().getTime();
    if (discovered && at - discovered.at < discovered.ttlMs) return discovered.configuration;
    const pending = client
      .discovery(providerUrl, settings.clientId, undefined, clientAuth(settings.clientSecret), {
        timeout: PROVIDER_TIMEOUT_SECONDS,
        execute: [
          // Se comprueba la firma del token aunque llegue directo del proveedor.
          client.enableNonRepudiationChecks,
          // La configuración solo deja pasar http cuando el proveedor está en la propia máquina.
          ...(providerUrl.protocol === "http:" ? [client.allowInsecureRequests] : []),
        ],
      })
      .then((config) => {
        // Desde aquí, cada llamada de la librería al proveedor se cuenta antes de salir.
        config[client.customFetch] = gatedFetch;
        return config;
      });
    const entry = { at, ttlMs: DISCOVERY_TTL_MS, configuration: pending };
    discovered = entry;
    pending.catch(() => {
      // Se guarda el fallo desde que se supo, no desde que se preguntó.
      if (discovered === entry) {
        discovered = { at: clock().getTime(), ttlMs: discoveryRetryMs, configuration: pending };
      }
    });
    return pending;
  }

  async function seal(value: FlowState | LinkState, context: string): Promise<string> {
    return flowBox.seal(JSON.stringify(value), context);
  }

  async function unseal(sealed: string | undefined, context: string): Promise<unknown> {
    if (!sealed) return null;
    try {
      const value: unknown = JSON.parse(await flowBox.open(sealed, context));
      const exp = (value as { exp?: unknown } | null)?.exp;
      if (typeof exp !== "number" || exp <= clock().getTime()) return null;
      return value;
    } catch {
      return null;
    }
  }

  /**
   * Empieza la entrada: devuelve a dónde mandar a la persona y la cookie que hay que dejarle.
   * Lanza si no se puede leer la descripción del proveedor, y `OidcRateLimitedError` si la
   * dirección de `request` pasó su tope de inicios que no terminaron en entrada (ADR 0133).
   *
   * El inicio se cuenta por la dirección de quien pide, antes de leer la descripción del
   * proveedor; si después algo falla y no sale ninguna cookie, se descuenta. Sin `request` (o sin
   * dirección, en una instalación que no dijo de dónde sale) no se cuenta: no hay en qué confiar.
   *
   * Con `reauth` es un flujo para volver a identificarse desde la cuenta (ADR 0117): le pide al
   * proveedor una identificación nueva aunque la persona tenga abierta su sesión allá
   * (`prompt=login`, y `max_age=0`, con el que el estándar obliga a mandar `auth_time`), y la
   * vuelta va siempre a la cuenta.
   */
  async function begin(
    next: unknown,
    options: { reauth?: ReauthRequest; request?: RequestInfo } = {},
  ): Promise<{ redirectTo: string; flowCookie: string }> {
    const { reauth } = options;
    const request = options.request ?? {};
    const address = addressForLimit(request.address ?? null, trackAddress);
    if (trackAddress && !request.address) securityLog.addressUnresolved(request);
    let start: { admission: Extract<Admission, { ok: true }>; flow: FlowStart } | undefined;
    if (address) {
      const rule = oidcStartRule(limits, address);
      const admission = await admit(limitOptions, [rule]);
      if (!admission.ok) {
        securityLog.rateLimited(
          {
            scope: "oidc_start",
            by: admission.by,
            until: admission.until,
            subject: admission.subject,
            ...(reauth ? { userId: reauth.userId } : {}),
          },
          request,
        );
        throw new OidcRateLimitedError(admission.retryAfterSeconds);
      }
      const counted = admission.counted.find((entry) => entry.key === rule.key);
      if (counted) {
        start = {
          admission,
          flow: { address, windowStartedAt: counted.windowStartedAt.getTime() },
        };
      }
    }
    try {
      const config = await configuration();
      const verifier = client.randomPKCECodeVerifier();
      const state = client.randomState();
      const nonce = client.randomNonce();
      const url = client.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri,
        scope: settings.scopes,
        code_challenge: await client.calculatePKCECodeChallenge(verifier),
        code_challenge_method: "S256",
        state,
        nonce,
        ...(reauth ? { prompt: "login", max_age: "0" } : {}),
      });
      const flowCookie = await seal(
        {
          state,
          nonce,
          verifier,
          next: reauth ? ACCOUNT_PATH : safeReturnPath(next),
          exp: clock().getTime() + OIDC_FLOW_TTL_MS,
          ...(reauth ? { reauth: { userId: reauth.userId, sessionId: reauth.sessionId } } : {}),
          ...(start ? { start: start.flow } : {}),
        },
        FLOW_CONTEXT,
      );
      return { redirectTo: url.toString(), flowCookie };
    } catch (error) {
      // No salió ninguna cookie: ese inicio no queda contado. La regla del inicio es de las que
      // descuentan lo que sale bien, así que `refundSuccess` la descuenta entera.
      await start?.admission.refundSuccess();
      throw error;
    }
  }

  interface Identity {
    issuer: string;
    sub: string;
    email: string | null;
    /** El proveedor entregó un correo, pero no sirve para comparar. */
    emailAmbiguous: boolean;
    emailVerified: boolean;
    /**
     * Cuánto antes de emitir el token se identificó la persona (`identificationAge`), o nulo si el
     * token no lo dice.
     */
    identificationAge: number | null;
  }

  /** Canjea el código y devuelve quién dice el proveedor que es. Lanza si algo no cuadra. */
  async function identityFrom(params: URLSearchParams, flow: FlowState): Promise<Identity> {
    const config = await configuration();
    // La dirección se arma con la de la app, no con la que traiga la petición: detrás de un
    // intermediario pueden no coincidir, y el proveedor compara con la registrada.
    const currentUrl = new URL(redirectUri);
    currentUrl.search = params.toString();
    const tokens = await client.authorizationCodeGrant(config, currentUrl, {
      pkceCodeVerifier: flow.verifier,
      expectedState: flow.state,
      expectedNonce: flow.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims) throw new Error("the provider returned no ID token");
    const issuer = config.serverMetadata().issuer;
    const { sub } = claims;
    if (!isText(sub) || sub.length > SUB_MAX_LENGTH) throw new Error("invalid subject");

    // El correo sale del token. Si el token no lo trae, se le pregunta al proveedor, que debe
    // responder por la misma persona.
    let source: Readonly<Record<string, unknown>> = claims;
    if (claims.email === undefined && config.serverMetadata().userinfo_endpoint) {
      source = await client.fetchUserInfo(config, tokens.access_token, sub);
    }
    const email = isText(source.email) ? source.email : null;
    const emailAmbiguous = email !== null && foldsIntoBasicLetters(email);
    return {
      issuer,
      sub,
      email: email === null || emailAmbiguous ? null : normalizeEmail(email),
      emailAmbiguous,
      // Solo vale el verdadero de verdad: ni un texto "true" ni un dato ausente.
      emailVerified: source.email_verified === true,
      // Del token, nunca de la consulta aparte: es lo que el proveedor firmó para este flujo.
      identificationAge: identificationAge(claims),
    };
  }

  /**
   * Enlaza la identidad del proveedor con una persona de la app. Repetirlo no cambia nada.
   * Responde falso, sin tocar nada, si entre medio la identidad quedó enlazada a otra persona.
   */
  async function link(userId: string, providerId: string, sub: string): Promise<boolean> {
    return db.transaction(async (tx) => {
      await tx
        .insert(account)
        .values({ userId, providerId, accountId: sub })
        .onConflictDoNothing({ target: [account.providerId, account.accountId] });
      const [owner] = await tx
        .select({ userId: account.userId })
        .from(account)
        .where(and(eq(account.providerId, providerId), eq(account.accountId, sub)));
      if (owner?.userId !== userId) return false;
      // El proveedor respondió por el correo: queda comprobado también en la app.
      await tx
        .update(user)
        .set({ emailVerified: true })
        .where(and(eq(user.id, userId), eq(user.emailVerified, false)));
      return true;
    });
  }

  /** Decide a quién corresponde la identidad que entregó el proveedor. */
  async function resolve(identity: Identity, next: string): Promise<OidcOutcome> {
    const providerId = oidcProviderId(identity.issuer);
    const [linked] = await db
      .select({ userId: account.userId })
      .from(account)
      .where(and(eq(account.providerId, providerId), eq(account.accountId, identity.sub)));
    if (linked) return { kind: "signed_in", userId: linked.userId, next, linked: false };

    if (identity.email === null) {
      const reason = identity.emailAmbiguous ? "email_ambiguous" : "no_email";
      return { kind: "rejected", reason, next };
    }
    if (!identity.emailVerified) return { kind: "rejected", reason: "email_unverified", next };
    const [found] = await db
      .select({ id: user.id, emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.email, identity.email));
    if (!found) return { kind: "rejected", reason: "no_account", next };

    // Dos casos piden una prueba más antes de enlazar:
    // - La app nunca comprobó el correo de la cuenta. Si quien la creó no es el dueño del
    //   correo, enlazar sin más le dejaría una cuenta que el dueño usaría creyéndola suya.
    // - La cuenta ya tiene otra identidad de este proveedor. El mismo correo con otro `sub`
    //   puede ser otra persona que heredó el correo.
    // La prueba es la contraseña de la cuenta: quien la sabe demuestra que la cuenta es suya.
    const [sameProvider] = await db
      .select({ id: account.id })
      .from(account)
      .where(and(eq(account.userId, found.id), eq(account.providerId, providerId)));
    if (!found.emailVerified || sameProvider) {
      const [credential] = await db
        .select({ password: account.password })
        .from(account)
        .where(and(eq(account.userId, found.id), eq(account.providerId, CREDENTIAL_PROVIDER)));
      if (credential?.password) {
        const linkCookie = await seal(
          {
            providerId,
            sub: identity.sub,
            userId: found.id,
            email: identity.email,
            next,
            exp: clock().getTime() + OIDC_FLOW_TTL_MS,
          },
          LINK_CONTEXT,
        );
        return { kind: "confirm_password", linkCookie, next };
      }
      // Sin contraseña no hay con qué confirmar. Una cuenta que nadie pudo usar todavía (sin
      // contraseña y sin otra identidad) se enlaza; una con otra identidad, no.
      if (sameProvider) return { kind: "rejected", reason: "identity_conflict", next };
    }
    if (!(await link(found.id, providerId, identity.sub))) {
      return { kind: "rejected", reason: "identity_conflict", next };
    }
    return { kind: "signed_in", userId: found.id, next, linked: true };
  }

  /**
   * La vuelta de un flujo para volver a identificarse. Solo vale la identidad ya enlazada a la
   * persona que lo pidió: no se enlaza nada ni se pide la contraseña. Y el token tiene que
   * demostrar una identificación de hace a lo más `REAUTH_WINDOW_MS`, medida con el reloj del
   * proveedor (`identificationAge`). Si el proveedor no lo demuestra, no cambia nada.
   */
  async function resolveReauth(identity: Identity, reauth: ReauthRequest): Promise<OidcOutcome> {
    const next = ACCOUNT_PATH;
    const [linked] = await db
      .select({ userId: account.userId })
      .from(account)
      .where(
        and(
          eq(account.providerId, oidcProviderId(identity.issuer)),
          eq(account.accountId, identity.sub),
        ),
      );
    if (linked?.userId !== reauth.userId) {
      return { kind: "rejected", reason: "reauth_other_person", next, reauth: true };
    }
    const age = identity.identificationAge;
    if (age === null) return { kind: "rejected", reason: "reauth_unproven", next, reauth: true };
    if (age > REAUTH_MAX_AGE_SECONDS) {
      return { kind: "rejected", reason: "reauth_stale", next, reauth: true };
    }
    return {
      kind: "reidentified",
      userId: reauth.userId,
      sessionId: reauth.sessionId,
      ageSeconds: age,
      next,
    };
  }

  /**
   * Termina la entrada con lo que devolvió el proveedor y la cookie del flujo. Nunca lanza por
   * algo que venga de afuera: lo que no cuadra termina en un rechazo con su motivo.
   */
  async function complete(input: {
    params: URLSearchParams;
    flowCookie: string | undefined;
    /** De dónde llegó la vuelta: su dirección (si la instalación la configuró) y su número. */
    request: RequestInfo;
  }): Promise<OidcOutcome> {
    const flow = await unseal(input.flowCookie, FLOW_CONTEXT);
    const reauth = isFlowState(flow) ? flow.reauth : undefined;
    const reject = (
      reason: OidcRejection,
      next: string,
      detail?: Record<string, unknown>,
    ): OidcOutcome => {
      logger.warn("auth.oidc.rejected", { reason, ...(reauth ? { reauth: true } : {}), ...detail });
      return reauth
        ? { kind: "rejected", reason, next: ACCOUNT_PATH, reauth: true }
        : { kind: "rejected", reason, next };
    };
    if (!isFlowState(flow)) return reject("flow_invalid", safeReturnPath(null));
    const next = safeReturnPath(flow.next);
    if (input.params.get("state") !== flow.state) return reject("flow_invalid", next);

    // Se cuenta justo antes de la primera llamada al proveedor, desde adentro de la librería
    // (`gatedFetch`, ADR 0133). Lo que ella rechaza antes de llamar (un `iss` que no calza, un
    // error que trae la vuelta) no gasta ninguna llave, como no la gastan una cookie que no abre
    // o un `state` que no coincide. Las llaves de la dirección y de todos descuentan lo que
    // termina en entrada.
    const flowCookie = input.flowCookie ?? "";
    let admitted: Extract<Admission, { ok: true }> | undefined;
    let refused: Extract<Admission, { ok: false }> | undefined;
    let countFailed: { error: unknown } | undefined;
    let counting: Promise<void> | undefined;
    const gate: ProviderGate = {
      pass() {
        counting ??= (async () => {
          const address = addressForLimit(input.request.address ?? null, trackAddress);
          if (trackAddress && !input.request.address) securityLog.addressUnresolved(input.request);
          let result: Admission;
          try {
            result = await admit(limitOptions, oidcCallbackRules(limits, { flowCookie, address }));
          } catch (error) {
            // La base no respondió: la llamada no sale, y la vuelta termina con ese error.
            countFailed = { error };
            throw error;
          }
          if (!result.ok) {
            refused = result;
            throw new ProviderCallRefused();
          }
          admitted = result;
        })();
        return counting;
      },
    };

    let identity: Identity;
    try {
      identity = await providerCalls.run(gate, () => identityFrom(input.params, flow));
    } catch (error) {
      // Lo que pasó se lee de la cuenta, no del error que deja salir la librería.
      if (countFailed) throw countFailed.error;
      if (refused) {
        securityLog.rateLimited(
          {
            scope: "oidc_callback",
            by: refused.by,
            until: refused.until,
            subject: refused.subject,
          },
          input.request,
        );
        return reauth
          ? { kind: "rejected", reason: "rate_limited", next: ACCOUNT_PATH, reauth: true }
          : { kind: "rejected", reason: "rate_limited", next };
      }
      const denied = error instanceof client.AuthorizationResponseError;
      return reject(denied ? "provider_denied" : "provider_error", next, {
        error: describeError(error),
      });
    }
    /** Lo que termina en entrada no gasta cupo de la dirección ni de todos, ni su inicio. */
    const refund = async () => {
      await admitted?.refundSuccess();
      if (flow.start) {
        await refundOidcStart(limitOptions, limits, {
          flowCookie,
          address: flow.start.address,
          windowStartedAt: new Date(flow.start.windowStartedAt),
        });
      }
    };
    if (reauth) {
      const outcome = await resolveReauth(identity, reauth);
      if (outcome.kind === "rejected") return reject(outcome.reason, next);
      await refund();
      return outcome;
    }
    const outcome = await resolve(identity, next);
    if (outcome.kind === "rejected") return reject(outcome.reason, next);
    await refund();
    if (outcome.kind === "signed_in") {
      logger.info("auth.oidc.signed_in", { userId: outcome.userId, linked: outcome.linked });
    } else {
      logger.info("auth.oidc.confirmation_required");
    }
    return outcome;
  }

  /** Lo que muestra la pantalla que pide la contraseña, o nulo si no hay nada pendiente. */
  async function readPendingLink(linkCookie: string | undefined): Promise<PendingLink | null> {
    const pending = await unseal(linkCookie, LINK_CONTEXT);
    if (!isLinkState(pending)) return null;
    return { email: pending.email, next: safeReturnPath(pending.next) };
  }

  /**
   * Enlaza la identidad pendiente si la contraseña es la de la cuenta. La contraseña se
   * comprueba por la entrada de siempre: cuenta para el mismo límite de intentos y, si es
   * buena, deja la sesión abierta.
   */
  async function confirmLink(
    input: { linkCookie: string | undefined; password: string },
    service: Pick<AuthService, "signIn">,
    requestHeaders: Headers,
  ): Promise<WithHeaders<ConfirmLinkResult>> {
    const pending = await unseal(input.linkCookie, LINK_CONTEXT);
    if (!isLinkState(pending)) {
      return { result: { ok: false, reason: "expired" }, responseHeaders: new Headers() };
    }
    const signedIn = await service.signIn(
      { email: pending.email, password: input.password },
      requestHeaders,
    );
    if (!signedIn.result.ok) return { ...signedIn, result: signedIn.result };
    if (signedIn.result.userId !== pending.userId) {
      // El correo ya no es de la cuenta que estaba pendiente: no se enlaza nada.
      logger.warn("auth.oidc.rejected", { reason: "link_user_changed" });
      return { ...signedIn, result: { ok: false, reason: "expired" } };
    }
    if (!(await link(pending.userId, pending.providerId, pending.sub))) {
      // Mientras la persona escribía su contraseña, la identidad quedó enlazada a otra cuenta.
      logger.warn("auth.oidc.rejected", { reason: "identity_conflict" });
      return { ...signedIn, result: { ok: false, reason: "expired" } };
    }
    logger.info("auth.oidc.signed_in", { userId: pending.userId, linked: true });
    return {
      ...signedIn,
      result: { ok: true, userId: pending.userId, next: safeReturnPath(pending.next) },
    };
  }

  /**
   * Marca como identificada la sesión que volvió del proveedor y le da un token nuevo
   * (`markIdentified`), y pone su cookie con `issueCookie`. Solo si la sesión de este navegador
   * (`session`: su número y el token de su cookie, leídos en esta petición) es la que empezó el
   * flujo y sigue con ese token: si entretanto salió, entró con otra cuenta, la sesión se cerró o
   * estrenó token por otro lado, no marca nada. Dice si quedó marcada.
   *
   * Si la base no responde al marcar, tampoco marca: se anota por el registro, que no escribe los
   * valores de la consulta (entre ellos va el token de la cookie), y la persona vuelve a su cuenta
   * con el aviso. Si poner la cookie falla, la marca queda hecha con un token que nadie tiene: la
   * persona vuelve a entrar. Se anota, sin el token.
   */
  async function reidentify(
    outcome: Extract<OidcOutcome, { kind: "reidentified" }>,
    browser: {
      session: { id: string; token: string } | null;
      issueCookie: (token: string) => Promise<void>;
    },
  ): Promise<boolean> {
    const reject = (reason: OidcRejection) => {
      logger.warn("auth.oidc.rejected", { reason, reauth: true });
      return false;
    };
    if (browser.session?.id !== outcome.sessionId) return reject("reauth_session_changed");
    let token: string | null;
    try {
      token = await markIdentified(db, {
        userId: outcome.userId,
        sessionId: outcome.sessionId,
        sessionToken: browser.session.token,
        ageSeconds: outcome.ageSeconds,
      });
    } catch (error) {
      logger.error("auth.reidentify_failed", { userId: outcome.userId, by: "provider", error });
      return false;
    }
    if (token === null) return reject("reauth_session_changed");
    logger.info("auth.reidentified", { userId: outcome.userId, by: "provider" });
    try {
      await browser.issueCookie(token);
    } catch (error) {
      logger.error("auth.rotated_session_cookie_failed", { userId: outcome.userId, error });
    }
    return true;
  }

  return {
    /** Nombre para el botón, si la instalación puso uno. */
    name: settings.name,
    redirectUri,
    begin,
    complete,
    reidentify,
    readPendingLink,
    confirmLink,
  };
}

export type Oidc = ReturnType<typeof createOidc>;

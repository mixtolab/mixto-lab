/**
 * Lo que el servidor le dice al navegador en cada respuesta (S2, ADR 0058): la política de
 * contenido, que no adivine tipos, qué dirección de origen manda a otros sitios, que vuelva
 * siempre por https y que no guarde copia de lo que no es un archivo estático.
 *
 * Todo sale de aquí y lo pone `proxy.ts`, en los dos modos. No depende del marco web para poder
 * probarlo directo.
 */

/** Cabecera de la petición con el nonce, para lo que el servidor escribe en la página. */
export const NONCE_HEADER = "x-nonce";

/** Un año, también para los subdominios. Solo bajo https: por http el navegador la ignora. */
export const HSTS = "max-age=31536000; includeSubDomains";

/**
 * La dirección completa viaja solo dentro de la app. Afuera no se manda nada: ni la ruta (que
 * dice qué espacio y qué dataset se mira) ni el origen.
 *
 * No es `no-referrer` para toda la app: con esa política el navegador manda `Origin: null` al
 * enviar un formulario sin JavaScript, y tanto la guarda de `proxy.ts` como la del marco web lo
 * rechazan como si viniera de otro sitio.
 */
export const REFERRER_POLICY = "same-origin";

/** En las rutas con un token de un solo uso no se manda la dirección a nadie, ni a la propia app. */
export const TOKEN_REFERRER_POLICY = "no-referrer";
export const TOKEN_ROBOTS = "noindex, nofollow";

export const NO_STORE = "no-store";

/** Lo que pide salir: que el navegador borre la caché y lo guardado por la app (ver ADR 0058). */
export const CLEAR_SITE_DATA = '"cache", "storage"';

/** Que el aviso de una violación traiga los primeros caracteres de lo bloqueado. */
const REPORT_SAMPLE = "'report-sample'";

export interface PolicyOptions {
  /** La app se sirve por https (`APP_URL`). */
  https: boolean;
  /** `next dev`: el marco necesita `eval` y estilos en línea para mostrar sus errores. */
  development: boolean;
}

/** Un nonce nuevo: 16 bytes al azar en base64. Uno por petición. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/**
 * La política de contenido. Con nonce, solo corren los scripts y los estilos en línea que lo
 * llevan, y lo que esos scripts carguen (`'strict-dynamic'`). Sin nonce (archivos estáticos), no
 * corre nada en línea.
 */
export function contentSecurityPolicy(nonce: string | null, options: PolicyOptions): string {
  const scripts = nonce ? ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"] : ["'self'"];
  const styles = nonce ? ["'self'", `'nonce-${nonce}'`] : ["'self'"];
  if (options.development) {
    scripts.push("'unsafe-eval'");
    // Con un nonce en la lista, el navegador no hace caso de 'unsafe-inline': en desarrollo va solo.
    styles.splice(0, styles.length, "'self'", "'unsafe-inline'");
  }
  const directives: Array<[string, ...string[]]> = [
    ["default-src", "'self'"],
    // 'report-sample' no deja pasar nada: pide que el aviso de lo bloqueado traiga su comienzo,
    // para saber qué fue. Los recorridos lo usan para reconocer lo que inyectan a propósito.
    ["script-src", ...scripts, REPORT_SAMPLE],
    ["style-src", ...styles, REPORT_SAMPLE],
    // Los dibujos de los conectores van como imagen `data:` (`ConnectorIcon`): como imagen, un SVG
    // no corre nada ni pide nada a la red. Solo las imágenes abren `data:`.
    ["img-src", "'self'", "data:"],
    ["font-src", "'self'"],
    ["connect-src", "'self'"],
    ["object-src", "'none'"],
    ["base-uri", "'none'"],
    // Los formularios solo van a la app. Entrar con el proveedor de identidad también empieza
    // en una ruta de la app, que responde una página y no una redirección (`providerHandoff`).
    ["form-action", "'self'"],
    ["frame-ancestors", "'none'"],
  ];
  if (options.https) directives.push(["upgrade-insecure-requests"]);
  return directives.map((parts) => parts.join(" ")).join("; ");
}

/** Archivos que el marco sirve tal cual desde la construcción: llevan su propia caché, para siempre. */
export function isStaticAsset(pathname: string): boolean {
  return pathname.startsWith("/_next/static/");
}

export interface ResponseContext {
  pathname: string;
  /** El nonce de esta petición; nulo en un archivo estático. */
  nonce: string | null;
  /** La ruta lleva un token de un solo uso (`/invite/…`, `/reset-password/…`). */
  tokenPath: boolean;
}

/** Las cabeceras de seguridad de una respuesta, en minúsculas. */
export function securityHeaders(
  response: ResponseContext,
  options: PolicyOptions,
): Array<[string, string]> {
  const headers: Array<[string, string]> = [
    ["content-security-policy", contentSecurityPolicy(response.nonce, options)],
    ["x-content-type-options", "nosniff"],
    ["referrer-policy", response.tokenPath ? TOKEN_REFERRER_POLICY : REFERRER_POLICY],
  ];
  if (response.tokenPath) headers.push(["x-robots-tag", TOKEN_ROBOTS]);
  if (options.https) headers.push(["strict-transport-security", HSTS]);
  // Todo lo que no es un archivo de la construcción sale de la base o depende de quién pide.
  if (!isStaticAsset(response.pathname)) headers.push(["cache-control", NO_STORE]);
  return headers;
}

export function policyOptionsFor(
  config: { APP_URL: string },
  nodeEnv: string | undefined,
): PolicyOptions {
  return {
    https: /^https:/i.test(config.APP_URL),
    development: nodeEnv === "development",
  };
}

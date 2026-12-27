/** A dónde va quien entra y dónde está la pantalla de entrada. */
export const LOGIN_PATH = "/login";
export const HOME_PATH = "/";
/** La cuenta de quien tiene sesión: su contraseña, sus sesiones abiertas y su idioma (ADR 0060). */
export const ACCOUNT_PATH = "/account";
/** Pedir el enlace para elegir otra contraseña, y la pantalla que abre ese enlace. */
export const FORGOT_PASSWORD_PATH = "/forgot-password";
export const RESET_PASSWORD_PATH = "/reset-password";
/**
 * Salir: una ruta que recibe un formulario normal, no una acción del servidor, porque su respuesta
 * lleva `Clear-Site-Data` (ADR 0058).
 */
export const SIGN_OUT_PATH = "/api/auth/sign-out";
/**
 * A dónde lleva una salida que no pudo borrar la sesión (ADR 0245). Se arma sin leer la base: es
 * lo que puede estar caído.
 */
export const SIGN_OUT_FAILED_PATH = "/sign-out-failed";
/**
 * Empezar la entrada con el proveedor de identidad: una ruta que recibe un formulario normal y
 * responde una página de la app que manda a la persona al proveedor (ADR 0058, cambios de la
 * revisión).
 */
export const OIDC_START_PATH = "/api/auth/oidc/start";

/** Rutas cuyo último tramo es un token de un solo uso: quien lo tiene, entra. */
const TOKEN_PATHS = [RESET_PASSWORD_PATH, "/invite"];

function tokenPrefixOf(pathname: string): string | null {
  for (const prefix of TOKEN_PATHS) {
    if (pathname.startsWith(`${prefix}/`) && pathname.length > prefix.length + 1) return prefix;
  }
  return null;
}

/**
 * Dice si la ruta lleva un token de un solo uso. Esas páginas no mandan su dirección a nadie ni
 * se indexan (ADR 0058).
 */
export function isTokenPath(pathname: string): boolean {
  return tokenPrefixOf(pathname) !== null;
}

/**
 * La ruta tal como puede ir al registro. En las rutas de enlace de un solo uso, el token se
 * cambia por una marca: quien lee el registro no tiene por qué poder usar el enlace.
 */
export function pathForLog(pathname: string): string {
  const prefix = tokenPrefixOf(pathname);
  return prefix ? `${prefix}/[token]` : pathname;
}

/** Saltos de línea, tabulaciones y parecidos: los navegadores los quitan al leer una dirección. */
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Devuelve la ruta a la que volver después de entrar, solo si es una ruta de esta misma app.
 * Cualquier otra cosa (otro sitio, `//otro.sitio`, barras invertidas) se cambia por el inicio,
 * para que un enlace a la pantalla de entrada no sirva para mandar a la gente a otro lado.
 */
export function safeReturnPath(value: unknown): string {
  if (typeof value !== "string" || value.length > 2000) return HOME_PATH;
  if (!value.startsWith("/") || value.startsWith("//")) return HOME_PATH;
  if (value.includes("\\") || hasControlCharacter(value)) return HOME_PATH;
  try {
    const base = "http://app.invalid";
    const url = new URL(value, base);
    if (url.origin !== base) return HOME_PATH;
    if (url.pathname === LOGIN_PATH) return HOME_PATH;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return HOME_PATH;
  }
}

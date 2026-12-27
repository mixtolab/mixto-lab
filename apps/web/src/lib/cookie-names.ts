/**
 * Nombres y atributos de las cookies de la app. Sirven al servidor y al navegador.
 *
 * Por https cada cookie lleva el prefijo `__Host-`: el navegador solo la guarda si va con
 * `Secure`, en la ruta raíz y sin dominio. Así nadie desde una conexión sin cifrar ni desde otro
 * subdominio puede escribirla en lugar de la app (ADR 0058). Por http (una instalación de prueba
 * en el propio equipo) no hay prefijo, porque el navegador no aceptaría la cookie.
 */
import { SIDEBAR_COOKIE_NAME } from "../components/shell/constants";

export const HOST_PREFIX = "__Host-";

export function cookieName(base: string, secure: boolean): string {
  return secure ? `${HOST_PREFIX}${base}` : base;
}

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Atributos de una cookie de preferencia que escribe el servidor (modo de color, idioma). */
export function preferenceCookieOptions(secure: boolean) {
  return {
    path: "/",
    maxAge: ONE_YEAR_SECONDS,
    sameSite: "lax" as const,
    httpOnly: true,
    secure,
  };
}

export type SidebarState = "collapsed" | "expanded";

/**
 * La cookie de la barra lateral tal como la escribe el navegador. El servidor le dice si la app va
 * por https: lo sabe por su dirección (`APP_URL`), igual que para las demás cookies.
 */
export function sidebarCookie(state: SidebarState, secure: boolean): string {
  const parts = [
    `${cookieName(SIDEBAR_COOKIE_NAME, secure)}=${state}`,
    "path=/",
    `max-age=${ONE_YEAR_SECONDS}`,
    "samesite=lax",
  ];
  if (secure) parts.push("secure");
  return parts.join("; ");
}

/**
 * Dos cuidados que corren antes de cualquier ruta: cada petición lleva un identificador para
 * seguirla en el registro, y una petición que cambia algo solo se acepta si viene de la propia
 * app. La sesión viaja en una cookie; sin este cuidado, otra página podría pedir en nombre de
 * quien la visita.
 */
import { newRequestId } from "@mixto/core";

export const REQUEST_ID_HEADER = "x-request-id";
/**
 * Ruta de la petición, para lo que corre sin recibirla (elegir el idioma). La pone siempre el
 * paso previo, pisando lo que traiga la petición: nadie de afuera puede dictarla.
 */
export const REQUEST_PATH_HEADER = "x-mixto-path";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

/** Conserva el identificador que traiga la petición si tiene forma sana; si no, crea uno. */
export function requestIdFrom(headers: Headers): string {
  const incoming = headers.get(REQUEST_ID_HEADER);
  return incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : newRequestId();
}

/**
 * Dice si una petición que cambia algo viene de otro sitio. Los navegadores mandan `Origin` en
 * esas peticiones; si falta, se mira `Sec-Fetch-Site`. Una petición sin ninguna de las dos no
 * la armó una página en un navegador (es otro programa) y no se rechaza aquí.
 */
export function isCrossSiteWrite(
  request: { method: string; headers: Headers },
  appOrigin: string,
): boolean {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return false;
  const origin = request.headers.get("origin");
  if (origin !== null) return origin !== appOrigin;
  const site = request.headers.get("sec-fetch-site");
  return site !== null && site !== "same-origin" && site !== "none";
}

/** Dice si la petición es la carga de una página en el navegador (no un dato ni un archivo). */
export function isPageLoad(request: { method: string; headers: Headers }): boolean {
  if (request.method.toUpperCase() !== "GET") return false;
  const destination = request.headers.get("sec-fetch-dest");
  if (destination !== null) return destination === "document";
  return (
    request.headers.get("rsc") === null &&
    (request.headers.get("accept") ?? "").includes("text/html")
  );
}

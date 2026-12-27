// Un puerto escrito en una prueba (K3, ADR 0139): dos corridas a la vez, o una que quedó viva, se
// lo pisan. Los de los recorridos viven en un solo archivo, de donde los lee el turno; una prueba
// pide uno libre (puerto 0).

/** El único archivo que puede escribir puertos. */
export const DONDE_VAN_LOS_PUERTOS = "apps/web/e2e/env.ts";

const FORMAS = [
  // Una dirección de este equipo con su puerto, también dentro de una URL.
  /(?:\blocalhost|\b127\.0\.0\.1|\b0\.0\.0\.0|\[::1?\]):[1-9]\d{1,4}\b/,
  // `port: 4000`, `PORT=4000`, `SMTP_PORT: "4000"`, `puerto = 4000`.
  /(?:\b(?:port|puerto)|[A-Za-z0-9]_?(?:PORT|Port|Puerto)|\bPORT|_PUERTO)["']?\s*[:=]\s*["']?[1-9]\d{1,4}\b/,
  /\blisten\(\s*[1-9]\d{1,4}\b/,
  /(?:--port|--puerto)(?:=|\s+|["'],\s*["'])[1-9]\d{1,4}\b/,
];

/** Si la línea (sin comentarios) escribe un puerto. */
export function escribeUnPuerto(texto) {
  return FORMAS.some((forma) => forma.test(texto));
}

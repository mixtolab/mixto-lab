import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** El sitio armado. No se sube al repo: se arma con un comando. */
export const SITE = fileURLToPath(new URL("../dist/site", import.meta.url));

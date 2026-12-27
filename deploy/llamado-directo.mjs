// ¿Node partió con este archivo, o alguien lo importó? Lo usan los guiones para correr solo cuando
// los llaman (ADR 0260). Vive en `deploy/` porque el programador de la imagen también lo necesita.
//
// Node resuelve los enlaces de la ruta en `import.meta.url` y no en `process.argv[1]`: comparadas sin
// resolver, un guion llamado por un enlace (en macOS `/var` lo es) no hace nada y sale con 0, que en
// un control es un verde sin revisar.
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** `url` es el `import.meta.url` del guion que pregunta. */
export function llamadoDirecto(url, argv = process.argv) {
  const llamado = argv[1];
  // Sin ruta (`node -e`) o con un argumento que no es un archivo, no es este.
  if (!llamado || !existsSync(llamado)) return false;
  // Las dos rutas resueltas: así da igual si Node resolvió o no los enlaces de `url`.
  return realpathSync(llamado) === realpathSync(fileURLToPath(url));
}

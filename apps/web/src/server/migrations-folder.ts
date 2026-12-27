/**
 * Dónde están, junto a esta app, las migraciones que trae su versión (ADR 0065). `@mixto/db` sabe
 * dónde están en el código fuente, pero dentro de la construcción de la app esa ruta ya no existe:
 * `next.config.ts` hace viajar la carpeta con la salida y aquí se busca a partir del directorio de
 * trabajo, que es `apps/web` tanto en la salida `standalone` (su `server.js` se mueve ahí) como
 * en el repositorio. Si no está en ninguno de los dos lugares, devuelve `undefined` y la app no
 * arranca: nunca se compara contra otra cosa.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

/** Los lugares donde puede estar, relativos a `apps/web`: en la salida y en el repositorio. */
const CANDIDATES = [join("..", "..", "packages", "db", "drizzle")];

export function migrationsFolder(cwd: string = process.cwd()): string | undefined {
  for (const candidate of CANDIDATES) {
    const folder = resolve(cwd, candidate);
    if (existsSync(join(folder, "meta", "_journal.json"))) return folder;
  }
  return undefined;
}

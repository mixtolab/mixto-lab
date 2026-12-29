/**
 * Where, next to this app, the migrations its version brings are (ADR 0065). `@mixto/db` knows
 * where they are in the source code, but inside the app build that path no longer exists:
 * `next.config.ts` makes the folder travel with the output and here it is searched from the working
 * directory, which is `apps/web` both in the `standalone` output (its `server.js` moves there) and
 * in the repository. If it is in neither of the two places, it returns `undefined` and the app does
 * not start: it is never compared against something else.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

/** The places where it may be, relative to `apps/web`: in the output and in the repository. */
const CANDIDATES = [join("..", "..", "packages", "db", "drizzle")];

export function migrationsFolder(cwd: string = process.cwd()): string | undefined {
  for (const candidate of CANDIDATES) {
    const folder = resolve(cwd, candidate);
    if (existsSync(join(folder, "meta", "_journal.json"))) return folder;
  }
  return undefined;
}

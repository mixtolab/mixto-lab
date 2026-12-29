/**
 * Before the first walkthrough: notes which read roles (`mixto_reader_*`) there are on the server.
 * When the run ends, `roles-despues.ts` compares.
 */
import { readerRoles } from "./limpieza";

/** Where the snapshot is left: setup and closing run in the same Playwright process. */
export const BEFORE_KEY = "FLOWS_READER_ROLES_BEFORE";

export default async function anotarRoles(): Promise<void> {
  process.env[BEFORE_KEY] = JSON.stringify(await readerRoles());
}

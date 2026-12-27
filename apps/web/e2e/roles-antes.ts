/**
 * Antes del primer recorrido: anota qué roles de lectura (`mixto_reader_*`) hay en el servidor. Al
 * terminar la corrida, `roles-despues.ts` compara.
 */
import { readerRoles } from "./limpieza";

/** Dónde se deja la foto: la preparación y el cierre corren en el mismo proceso de Playwright. */
export const BEFORE_KEY = "FLOWS_READER_ROLES_BEFORE";

export default async function anotarRoles(): Promise<void> {
  process.env[BEFORE_KEY] = JSON.stringify(await readerRoles());
}

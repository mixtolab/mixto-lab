/**
 * After the last walkthrough, also if any failed: deletes what the walkthroughs left on the server
 * and checks that the read roles (`mixto_reader_*`) did not grow with respect to the snapshot of
 * `roles-antes.ts`. If they grew, the run fails and says which.
 */
import { dropAllReaderStores, grownBy, type ReaderRole, readerRoles } from "./limpieza";
import { BEFORE_KEY } from "./roles-antes";

function parseBefore(text: string | undefined): ReaderRole[] {
  const parsed: unknown = JSON.parse(text ?? "null");
  if (!Array.isArray(parsed)) {
    throw new Error("Falta la foto de los roles de lectura de antes de la corrida");
  }
  return parsed.flatMap((item: unknown): ReaderRole[] => {
    if (typeof item !== "object" || item === null) return [];
    const name: unknown = Reflect.get(item, "name");
    const databases: unknown = Reflect.get(item, "databases");
    if (typeof name !== "string" || !Array.isArray(databases)) return [];
    return [{ name, databases: databases.filter((d): d is string => typeof d === "string") }];
  });
}

export default async function comprobarRoles(): Promise<void> {
  const before = parseBefore(process.env[BEFORE_KEY]);
  await dropAllReaderStores();
  const grown = grownBy(before, await readerRoles());
  if (grown.length > 0) {
    throw new Error(
      [
        `Los recorridos dejaron ${grown.length} rol(es) de lectura sin borrar en el servidor:`,
        ...grown.map((role) => `  - ${role.name} (en ${role.databases.join(", ")})`),
      ].join("\n"),
    );
  }
}

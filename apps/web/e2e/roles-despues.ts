/**
 * Después del último recorrido, también si alguno falló: borra lo que los recorridos dejaron en el
 * servidor y comprueba que los roles de lectura (`mixto_reader_*`) no crecieron respecto de la
 * foto de `roles-antes.ts`. Si crecieron, la corrida falla y dice cuáles.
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

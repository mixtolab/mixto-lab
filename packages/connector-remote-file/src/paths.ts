/**
 * El nombre de un archivo dentro del lugar que eligió la persona (una carpeta de un enlace, el
 * prefijo de un almacén de objetos), revisado sin tocar la red. Un nombre que no se pueda leer sin
 * ambigüedad no llega a la fuente: así ningún nombre escrito en un recurso sale del lugar elegido.
 *
 * Reglas: partes separadas por `/`, ninguna vacía, ninguna `.` ni `..`, sin `\` y sin caracteres de
 * control (el contrato ya los rechaza en un campo de una línea; aquí se miran igual). Un nombre
 * nunca empieza con `/`. Tampoco puede subir de carpeta para un servidor que lo decodifique de
 * más (`..%2F`), con la misma regla que el conector de API.
 */
import { SourceError } from "@mixto/connectors";
import { climbs } from "@mixto/source-kit/climbs";

/** Lo más largo que puede ser un nombre, en bytes UTF-8 (el tope de una clave de un almacén). */
export const MAX_NAME_BYTES = 1024;

const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

function invalid(message: string): SourceError {
  return new SourceError("configuration", message);
}

/** Las partes de un nombre relativo, ya revisadas. Lanza `configuration` si no sirve. */
export function nameParts(text: string, what: string): string[] {
  if (text === "") throw invalid(`Write the ${what}`);
  if (Buffer.byteLength(text, "utf8") > MAX_NAME_BYTES) {
    throw invalid(`The ${what} is longer than allowed`);
  }
  if (CONTROL.test(text) || text.includes("\\")) {
    throw invalid(`The ${what} cannot carry a backslash or control characters`);
  }
  if (text.startsWith("/")) throw invalid(`The ${what} cannot start with /`);
  const parts = text.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") {
      throw invalid(`The ${what} cannot have empty parts, . or ..`);
    }
  }
  if (climbs(text)) {
    throw invalid(`The ${what} cannot go up a folder, not even with encoded slashes or dots`);
  }
  return parts;
}

/** La última parte de un nombre: con ella se sabe el formato por la extensión. */
export function baseName(parts: readonly string[]): string {
  return parts[parts.length - 1] ?? "";
}

/**
 * Codifica una parte de una ruta como pide la firma de un almacén de objetos (y sirve para toda
 * dirección): todo byte salvo `A-Z a-z 0-9 - _ . ~` va como `%XX`, con la letra en mayúscula.
 * `encodeURIComponent` deja sin codificar `! ' ( ) *`, que la firma sí pide codificados.
 */
export function encodePart(part: string): string {
  return encodeURIComponent(part).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

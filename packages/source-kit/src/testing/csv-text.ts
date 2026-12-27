/**
 * Armar un archivo CSV de prueba, para los conectores que leen archivos. Solo para pruebas: nada
 * de aquí se instala en una app de verdad.
 */
import type { CommonValue, UploadedContent } from "@mixto/connectors";

const SPECIAL = /[",\r\n]/;

/**
 * Un valor como lo escribe un archivo: sin comillas si no hace falta, vacío si es nulo, y entre
 * comillas (`""`) si es un texto vacío, para que no se confunda con un dato que falta.
 */
export function csvValue(value: CommonValue, delimiter = ","): string {
  if (value === null) return "";
  const text =
    typeof value === "string"
      ? value
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (text === "") return '""';
  if (SPECIAL.test(text) || text.includes(delimiter)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

/** Las filas como texto CSV, con el encabezado que se pida. */
export function csvText(
  header: readonly string[] | null,
  rows: readonly (readonly CommonValue[])[],
  options: { delimiter?: string; lineBreak?: string } = {},
): string {
  const delimiter = options.delimiter ?? ",";
  const lineBreak = options.lineBreak ?? "\n";
  const lines: string[] = [];
  if (header !== null) lines.push(header.map((name) => csvValue(name, delimiter)).join(delimiter));
  for (const row of rows)
    lines.push(row.map((value) => csvValue(value, delimiter)).join(delimiter));
  return `${lines.join(lineBreak)}${lineBreak}`;
}

/** Un contenido subido hecho con bytes que ya están en memoria, entregado en trozos de `chunk`. */
export function uploadedBytes(
  name: string,
  bytes: Uint8Array,
  options: { chunk?: number } = {},
): UploadedContent {
  const chunk = Math.max(1, options.chunk ?? 64 * 1024);
  return {
    name,
    size: bytes.byteLength,
    async *stream() {
      for (let start = 0; start < bytes.byteLength; start += chunk) {
        yield bytes.subarray(start, Math.min(bytes.byteLength, start + chunk));
      }
    },
  };
}

/** Un contenido subido hecho con texto. */
export function uploadedText(
  name: string,
  text: string,
  options: { chunk?: number } = {},
): UploadedContent {
  return uploadedBytes(name, new TextEncoder().encode(text), options);
}

/**
 * Building a test CSV file, for connectors that read files. Only for tests: nothing from here is
 * installed in a real app.
 */
import type { CommonValue, UploadedContent } from "@mixto/connectors";

const SPECIAL = /[",\r\n]/;

/**
 * A value as a file writes it: without quotes if not needed, empty if null, and between quotes
 * (`""`) if it is an empty text, so it is not confused with a missing value.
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

/** The rows as CSV text, with whatever header is asked. */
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

/** An uploaded content made of bytes already in memory, delivered in chunks of `chunk`. */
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

/** An uploaded content made of text. */
export function uploadedText(
  name: string,
  text: string,
  options: { chunk?: number } = {},
): UploadedContent {
  return uploadedBytes(name, new TextEncoder().encode(text), options);
}

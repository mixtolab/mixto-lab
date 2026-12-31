/**
 * The separator of a file does not depend on how the file is split into chunks, and a first row cut
 * inside quotes does not turn the file into a single column (ADR 0345).
 */
import { describe, expect, it } from "vitest";
import { detectDelimiter } from "./csv";
import { fileOptionsOf } from "./file-options";
import { textRows } from "./file-reader";
import { uploadedText } from "./testing/csv-text";

async function widths(text: string, chunk: number): Promise<number[]> {
  const out = new Set<number>();
  const upload = uploadedText("a.csv", text, { chunk });
  const signal = new AbortController().signal;
  for await (const group of textRows(upload, fileOptionsOf({}), signal)) {
    for (const row of group) out.add(row.cells.length);
  }
  return [...out];
}

const CHUNKS = [997, 64 * 1024, 100 * 1024, 10_000_000];
const LONG = "uno, dos, tres. ".repeat(6000);

describe("the separator of a file", () => {
  it.each(CHUNKS)(
    "is found in a first row cut inside quotes, in chunks of %i",
    async (chunk) => {
      for (const separator of [";", "\t", "|"]) {
        const row = ["1", "name", `"${LONG}"`, "end"].join(separator);
        expect(await widths(`${row}\n${row}\n`, chunk)).toEqual([4]);
      }
    },
    60_000,
  );

  it.each(CHUNKS)(
    "comes from the same text, in chunks of %i",
    async (chunk) => {
      // Up to the sample the file is split by commas; after it, semicolons would win.
      const early = "a,b\n".repeat(3);
      const filler = `${"x".repeat(5000)}\n`.repeat(14);
      const late = "1;2;3;4\n".repeat(40);
      expect(await widths(`${early}${filler}${late}`, chunk)).toEqual([2, 1]);
      // A separator that only shows up past the sample is not seen, whatever the chunk.
      expect(await widths(`${filler}${late}`, chunk)).toEqual([1]);
    },
    60_000,
  );

  it("prefers the quoted value left open only over a single row", () => {
    expect(detectDelimiter('id;note;"a, b, c, d, e', false)).toBe(";");
    expect(detectDelimiter('"id";"note";"a, b, c, d, e', false)).toBe(";");
    expect(detectDelimiter('id|"a\nb, c, d', false)).toBe("|");
    // Two rows that agree say more than a quote that opens after another separator.
    expect(detectDelimiter('a,b\n1,2\n3,"x;"""', false)).toBe(",");
    // A quote at the very start says nothing about the separator.
    expect(detectDelimiter('"a; b; c', false)).toBe(",");
  });

  it("keeps the reading of a whole file that leaves a quote open", () => {
    expect(detectDelimiter('a,b,c;"x', true)).toBe(",");
  });
});

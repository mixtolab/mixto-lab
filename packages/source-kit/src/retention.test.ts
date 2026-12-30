/**
 * A text reader does not let its cells retain the chunk they came from (ADR 0181).
 *
 * V8 keeps a text cut from another (`slice`) of 13 characters or more as a view of the big text:
 * while the cell lives, the whole chunk lives. The memory count of the shapes (`resultMemoryBytes`,
 * ADR 0175) weighs each text as a text of its own; with cells that retain their chunk, the heap has
 * much more than counted.
 *
 * What is looked at is memory, not time. A large file is read and a few rows are kept (as a row
 * limit, a filter or an aggregation does), everything else is released, the heap is cleaned and
 * what remains is compared with what those same rows built with own texts take: just what
 * `resultMemoryBytes` counts (its test, `packages/query/src/result-memory.test.ts`, compares that
 * count with the heap). The data is made up.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { CommonValue, ExecutionLimits, Row, UploadedContent } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import { fileOptionsOf } from "./file-options";
import { readFile } from "./file-reader";
import { csvText, uploadedText } from "./testing/csv-text";
import {
  columnLetters,
  uploadedWorkbook,
  type WorkbookCell,
  workbookBytes,
  xmlText,
} from "./testing/workbook";

setFlagsFromString("--expose-gc");
const collect: unknown = runInNewContext("gc");
if (typeof collect !== "function") throw new Error("The garbage collector is not exposed");
const gc = (): void => {
  collect();
  collect();
};

const LIMITS: ExecutionLimits = { maxRows: 1_000_000, maxBatchRows: 1000, timeoutMs: 600_000 };

/** One row of every how many is kept. */
const KEEP_EVERY = 25;
/** How many rows the file has: some 5 MB of CSV, many 64 KB chunks. */
const ROWS = 50_000;

/** The values of row `i`: texts of more than 13 characters (those V8 cuts as a view). */
function valuesOf(i: number, mark = ""): readonly [number, string, string, string] {
  return [
    i,
    `cliente${mark}-${String(i).padStart(7, "0")}-inventado`,
    `Calle de los Pruebas ${i} esquina ${i * 7}, sector norte`,
    `nota larga de la fila ${i}: ${"abcdefghij".repeat(3)}`,
  ];
}

/**
 * It goes in each name: it looks like the start of a spreadsheet escape (`_x000D_`), and is not.
 */
const NOT_ESCAPE = "_x";

const HEADER = ["id", "nombre", "direccion", "nota"];

/** An own text: what a source that decodes its texts builds, or the cache. */
const own = (text: string): string => Buffer.from(text, "latin1").toString("latin1");

/** Builds and releases: the result is not left in the caller's frame, which would keep it alive. */
async function discard(make: () => unknown): Promise<void> {
  await make();
}

/**
 * What what `make` builds takes in the heap, with everything else already released. It is built
 * once before without measuring: the first time the heap also keeps the code and type information
 * V8 builds on running, and that does not belong to the rows.
 */
async function retained<T>(make: () => Promise<T> | T): Promise<{ bytes: number; kept: T }> {
  await discard(make);
  gc();
  const before = process.memoryUsage().heapUsed;
  const kept = await make();
  gc();
  return { bytes: process.memoryUsage().heapUsed - before, kept };
}

/** Reads the whole file and keeps every `KEEP_EVERY`-th row: the rest is left to collect. */
async function keepSample(upload: UploadedContent, kind?: "workbook"): Promise<Row[]> {
  const cursor = await readFile({
    upload,
    ...(kind === undefined ? {} : { kind }),
    options: fileOptionsOf({}),
    typeOverrides: {},
    limits: LIMITS,
    signal: new AbortController().signal,
    onClose: () => {},
  });
  const kept: Row[] = [];
  let seen = 0;
  for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
    for (const row of batch) {
      if (seen % KEEP_EVERY === 0) kept.push(row);
      seen += 1;
    }
  }
  await cursor.close();
  expect(seen).toBe(ROWS);
  return kept;
}

/** The same rows that are kept, built with own texts. */
function control(mark = ""): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < ROWS; i += KEEP_EVERY) {
    const [id, ...texts] = valuesOf(i, mark);
    const row: CommonValue[] = [id];
    for (const text of texts) row.push(own(text));
    rows.push(row);
  }
  return rows;
}

/**
 * How much more than counted what was kept may take. With own texts it gives 1; the margin covers
 * what the heap moves between one measure and another.
 */
const MARGIN = 1.25;

function expectOwned(read: { bytes: number; kept: Row[] }, reference: { bytes: number }) {
  expect(read.kept).toHaveLength(ROWS / KEEP_EVERY);
  expect(read.bytes).toBeLessThanOrEqual(reference.bytes * MARGIN);
}

describe("las celdas de un lector no retienen su trozo", () => {
  it("un CSV grande: guardar pocas filas no guarda el archivo", async () => {
    const reference = await retained(control);
    const read = await retained(() => {
      const text = csvText(
        HEADER,
        Array.from({ length: ROWS }, (_, i) => valuesOf(i)),
      );
      return keepSample(uploadedText("clientes.csv", text, { chunk: 64 * 1024 }));
    });
    expectOwned(read, reference);
    // What was kept is what was read.
    expect(read.kept[3]).toEqual([...valuesOf(3 * KEEP_EVERY)]);
  }, 120_000);

  it.each([
    ["con textos compartidos", false],
    ["con textos en la celda", true],
  ])(
    "un libro grande %s",
    async (_name, inline) => {
      const reference = await retained(control);
      const read = await retained(() => {
        const rows: WorkbookCell[][] = [HEADER];
        for (let i = 0; i < ROWS; i += 1) {
          const [id, ...texts] = valuesOf(i);
          rows.push([id, ...texts.map((text) => (inline ? { inline: text } : text))]);
        }
        const bytes = workbookBytes([{ name: "Clientes", rows }]);
        return keepSample(uploadedWorkbook("clientes.xlsx", bytes), "workbook");
      });
      expectOwned(read, reference);
      expect(read.kept[3]).toEqual([...valuesOf(3 * KEEP_EVERY)]);
    },
    120_000,
  );
});

/**
 * A sheet written by hand, with each text in the cell `cellOf` builds: for the cell shapes the test
 * workbook builder does not write.
 */
function sheetXml(
  rows: readonly (readonly (number | string)[])[],
  cellOf: (text: string) => string,
) {
  const xml = rows.map((values, r) => {
    const cells = values.map((value, c) => {
      const reference = `${columnLetters(c)}${r + 1}`;
      return typeof value === "number"
        ? `<c r="${reference}"><v>${value}</v></c>`
        : `<c r="${reference}"${cellOf(xmlText(value))}</c>`;
    });
    return `<row r="${r + 1}">${cells.join("")}</row>`;
  });
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${xml.join("")}</sheetData></worksheet>`;
}

describe("ninguna forma de celda de un libro retiene su trozo", () => {
  // Each path by which a workbook cell gives a text, with a `_x` that is not an escape: if no
  // escape matches, removing escapes returns the same text, still cut from the chunk.
  const helped: [string, (text: string) => WorkbookCell][] = [
    ["un texto compartido", (text) => text],
    ["un texto en la celda", (text) => ({ inline: text })],
    ["el resultado de una fórmula", (text) => ({ formula: "A1", cached: text })],
    ["un error", (text) => ({ error: text })],
  ];
  const written: [string, (text: string) => string][] = [
    ["un texto en la celda sin <is>", (text) => ` t="inlineStr"><v>${text}</v>`],
    ["una fecha escrita", (text) => ` t="d"><v>${text}</v>`],
    ["un booleano que no es 0 ni 1", (text) => ` t="b"><v>${text}</v>`],
    ["un número que no es número", (text) => `><v>${text}</v>`],
  ];
  const cases: [string, (texts: readonly (number | string)[][]) => Uint8Array][] = [
    ...helped.map(
      ([name, cellOf]): [string, (rows: readonly (number | string)[][]) => Uint8Array] => [
        name,
        (rows) =>
          workbookBytes([
            {
              name: "Clientes",
              rows: rows.map((values, r) =>
                r === 0
                  ? values
                  : values.map((value) => (typeof value === "number" ? value : cellOf(value))),
              ),
            },
          ]),
      ],
    ),
    ...written.map(
      ([name, cellOf]): [string, (rows: readonly (number | string)[][]) => Uint8Array] => [
        name,
        (rows) =>
          workbookBytes([{ name: "Clientes", rows: [] }], {
            extraParts: { "xl/worksheets/sheet1.xml": sheetXml(rows, cellOf) },
          }),
      ],
    ),
  ];

  it.each(cases)(
    "%s",
    async (_name, bytesOf) => {
      const reference = await retained(() => control(NOT_ESCAPE));
      const read = await retained(() => {
        const rows: (number | string)[][] = [HEADER];
        for (let i = 0; i < ROWS; i += 1) rows.push([...valuesOf(i, NOT_ESCAPE)]);
        return keepSample(uploadedWorkbook("clientes.xlsx", bytesOf(rows)), "workbook");
      });
      expectOwned(read, reference);
      expect(read.kept[3]).toEqual([...valuesOf(3 * KEEP_EVERY, NOT_ESCAPE)]);
    },
    120_000,
  );
});

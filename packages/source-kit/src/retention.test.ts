/**
 * Un lector de texto no deja que sus celdas retengan el trozo del que salieron (ADR 0181).
 *
 * V8 guarda un texto cortado de otro (`slice`) de 13 caracteres o más como una vista del texto
 * grande: mientras viva la celda, vive el trozo entero. La cuenta de memoria de las formas
 * (`resultMemoryBytes`, ADR 0175) pesa cada texto como un texto propio; con celdas que retienen su
 * trozo, el montón tiene mucho más de lo contado.
 *
 * Lo que se mira es memoria, no tiempo. Se lee un archivo grande y se guardan pocas filas (como
 * hace un límite de filas, un filtro o una agregación), se suelta todo lo demás, se limpia el
 * montón y se compara lo que queda con lo que ocupan esas mismas filas armadas con textos propios:
 * justo lo que `resultMemoryBytes` cuenta (su prueba, `packages/query/src/result-memory.test.ts`,
 * compara esa cuenta con el montón). Los datos son inventados.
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

/** De cada cuántas filas se guarda una. */
const KEEP_EVERY = 25;
/** Cuántas filas tiene el archivo: unos 5 MB de CSV, muchos trozos de 64 KB. */
const ROWS = 50_000;

/** Los valores de la fila `i`: textos de más de 13 caracteres (los que V8 corta como vista). */
function valuesOf(i: number, mark = ""): readonly [number, string, string, string] {
  return [
    i,
    `cliente${mark}-${String(i).padStart(7, "0")}-inventado`,
    `Calle de los Pruebas ${i} esquina ${i * 7}, sector norte`,
    `nota larga de la fila ${i}: ${"abcdefghij".repeat(3)}`,
  ];
}

/** Va en cada nombre: parece el comienzo de un escape de la planilla (`_x000D_`), y no lo es. */
const NOT_ESCAPE = "_x";

const HEADER = ["id", "nombre", "direccion", "nota"];

/** Un texto propio: lo que arma una fuente que decodifica sus textos, o la caché. */
const own = (text: string): string => Buffer.from(text, "latin1").toString("latin1");

/** Arma y suelta: el resultado no queda en el marco de quien llama, que lo tendría vivo. */
async function discard(make: () => unknown): Promise<void> {
  await make();
}

/**
 * Lo que ocupa en el montón lo que arma `make`, ya soltado todo lo demás. Se arma una vez antes
 * sin medir: la primera vez el montón también guarda el código y la información de tipos que V8
 * arma al correr, y eso no es de las filas.
 */
async function retained<T>(make: () => Promise<T> | T): Promise<{ bytes: number; kept: T }> {
  await discard(make);
  gc();
  const before = process.memoryUsage().heapUsed;
  const kept = await make();
  gc();
  return { bytes: process.memoryUsage().heapUsed - before, kept };
}

/** Lee todo el archivo y guarda cada `KEEP_EVERY`-ésima fila: el resto queda para recoger. */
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

/** Las mismas filas que se guardan, armadas con textos propios. */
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
 * Cuánto más de lo contado puede ocupar lo guardado. Con los textos propios da 1; el margen cubre
 * lo que mueve el montón entre una medida y otra.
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
    // Lo que se guardó es lo que se leyó.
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
 * Una hoja escrita a mano, con cada texto en la celda que arma `cellOf`: para las formas de celda
 * que el armador de libros de prueba no escribe.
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
  // Cada camino por el que una celda del libro da un texto, con un `_x` que no es escape: si
  // ningún escape calza, quitar escapes devuelve el mismo texto, todavía cortado del trozo.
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

/**
 * A sheet of an Excel workbook is read like the same content in CSV: the same types and the same
 * values. It is tested with workbooks built here (`testing/workbook.ts`) and with one written by a
 * real spreadsheet: `testing/fixtures/libro-de-ventas.xlsx` is `libro-de-ventas.fods` converted
 * with `soffice --headless --convert-to xlsx`. All data is made up.
 */
import { readFileSync } from "node:fs";
import {
  type CommonType,
  type ExecutionLimits,
  type Row,
  SourceError,
  type UploadedContent,
} from "@mixto/connectors";
import { reusedChunks } from "@mixto/connectors/testing";
import { describe, expect, it } from "vitest";
import { fileOptionsOf } from "./file-options";
import { readFile } from "./file-reader";
import { MAX_CELL_CHARS, MAX_ROW_CELLS, MAX_ROW_CHARS, PARSED_BATCH_ROWS } from "./limits";
import { csvText, uploadedText } from "./testing/csv-text";
import {
  columnLetters,
  uploadedWorkbook,
  type WorkbookCell,
  type WorkbookSheet,
  workbookBytes,
  xmlText,
} from "./testing/workbook";
import {
  formatKind,
  MAX_CELL_STYLES,
  MAX_MARKUP_RUN_CHARS,
  MAX_SHARED_STRING_CHARS,
  MAX_SHARED_STRINGS,
  MAX_XML_DEPTH,
  openSheet,
  serialText,
  XML_PUSH_CHARS,
} from "./workbook";
import { entryContent, zipEntries } from "./zip";

const LIMITS: ExecutionLimits = { maxRows: 1_000_000, maxBatchRows: 1000, timeoutMs: 60_000 };

interface Read {
  readonly columns: { name: string; type: CommonType }[];
  readonly rows: Row[];
}

async function drain(open: Promise<import("@mixto/connectors").ResultCursor>): Promise<Read> {
  const cursor = await open;
  const rows: Row[] = [];
  for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
    rows.push(...batch);
  }
  await cursor.close();
  return { columns: cursor.columns.map(({ name, type }) => ({ name, type })), rows };
}

function readBook(
  bytes: Uint8Array | UploadedContent,
  options: Record<string, unknown> = {},
  more: {
    typeOverrides?: Record<string, CommonType>;
    limits?: Partial<ExecutionLimits>;
    signal?: AbortSignal;
  } = {},
): Promise<Read> {
  const upload = bytes instanceof Uint8Array ? uploadedWorkbook("libro.xlsx", bytes) : bytes;
  return drain(
    readFile({
      upload,
      kind: "workbook",
      options: fileOptionsOf(options),
      typeOverrides: more.typeOverrides ?? {},
      limits: { ...LIMITS, ...more.limits },
      signal: more.signal ?? new AbortController().signal,
      onClose: () => {},
    }),
  );
}

function readCsv(text: string, options: Record<string, unknown> = {}): Promise<Read> {
  return drain(
    readFile({
      upload: uploadedText("ventas.csv", text),
      options: fileOptionsOf(options),
      typeOverrides: {},
      limits: LIMITS,
      signal: new AbortController().signal,
      onClose: () => {},
    }),
  );
}

async function failure(run: Promise<unknown>): Promise<SourceError> {
  const error = await run.then(
    () => {
      throw new Error("It was expected to fail");
    },
    (caught: unknown) => caught,
  );
  if (!(error instanceof SourceError)) throw error;
  return error;
}

const book = (sheets: readonly WorkbookSheet[], options?: Parameters<typeof workbookBytes>[1]) =>
  workbookBytes(sheets, options);
const oneSheet = (rows: readonly (readonly WorkbookCell[])[], rowNumbers?: readonly number[]) =>
  book([{ name: "Hoja1", rows, ...(rowNumbers ? { rowNumbers } : {}) }]);

/** The serial number of a date in a workbook that counts from 1900 (past March 1900). */
const serialOf = (iso: string) =>
  (Date.parse(`${iso.length === 10 ? `${iso}T00:00:00` : iso}Z`) - Date.UTC(1899, 11, 30)) /
  86_400_000;

// ── The same table as the CSV ──────────────────────────────────────────────────────────

describe("una hoja da la misma tabla que el mismo contenido en CSV", () => {
  const HEADER = ["id", "cliente", "monto", "pagado", "fecha", "registrada", "codigo", "nota"];
  const DATA: [number, string, number, boolean, string, string, string, string | null][] = [
    [
      1,
      "Ana Ruiz",
      100.5,
      true,
      "2031-03-15",
      "2031-03-15 09:30:00",
      "007",
      'dice "hola", y se va',
    ],
    [2, "Beto Gil", 200, false, "2031-03-16", "2031-03-16 14:05:30", "010", null],
    [3, "Carla Peña", 0.25, true, "2031-04-01", "2031-04-01 23:59:59", "123", "línea\nnueva"],
  ];

  it("con números, textos, booleanos, fechas, fechas con hora y celdas vacías", async () => {
    const rows: WorkbookCell[][] = [
      HEADER,
      ...DATA.map(([id, cliente, monto, pagado, fecha, registrada, codigo, nota]) => [
        id,
        cliente,
        monto,
        pagado,
        { number: serialOf(fecha), format: "yyyy-mm-dd" },
        { number: serialOf(registrada.replace(" ", "T")), format: "yyyy-mm-dd hh:mm:ss" },
        codigo,
        nota,
      ]),
    ];
    const csv = csvText(
      HEADER,
      DATA.map((row) => row.map((value) => (typeof value === "boolean" ? String(value) : value))),
    );
    const fromBook = await readBook(oneSheet(rows));
    const fromCsv = await readCsv(csv);
    expect(fromBook).toEqual(fromCsv);
    expect(fromBook.columns.map((column) => column.type)).toEqual([
      "integer",
      "text",
      "decimal",
      "boolean",
      "date",
      "datetime",
      "text",
      "text",
    ]);
  });

  it("la marca decimal elegida no cambia los números de un libro, que siempre llevan punto", async () => {
    const bytes = oneSheet([["monto"], [100.5], [0.25]]);
    const comma = await readBook(bytes, { decimalSeparator: "comma" });
    expect(comma).toEqual(await readBook(bytes));
    expect(comma.rows).toEqual([["100.5"], ["0.25"]]);
  });

  it("el texto que significa vacío también vale en un libro", async () => {
    const { rows } = await readBook(oneSheet([["region"], ["norte"], ["NA"]]), { nullText: "NA" });
    expect(rows).toEqual([["norte"], [null]]);
  });

  it("sin encabezado, las columnas se nombran por su número", async () => {
    const { columns, rows } = await readBook(
      oneSheet([
        [1, "a"],
        [2, "b"],
      ]),
      { header: false },
    );
    expect(columns.map((column) => column.name)).toEqual(["column_1", "column_2"]);
    expect(rows).toEqual([
      [1, "a"],
      [2, "b"],
    ]);
  });
});

describe("un libro escrito por una planilla de verdad", () => {
  const bytes = new Uint8Array(
    readFileSync(new URL("./testing/fixtures/libro-de-ventas.xlsx", import.meta.url)),
  );

  it("copia cada trozo al recibirlo: un libro que llega de a un byte se lee igual", async () => {
    const whole = await readBook(bytes);
    const pieces = await readBook({
      name: "libro.xlsx",
      size: bytes.byteLength,
      stream: () => reusedChunks(bytes),
    });
    expect(pieces).toEqual(whole);
  });

  it("lee la primera hoja visible, con sus fechas, horas, fórmulas y textos", async () => {
    const { columns, rows } = await readBook(bytes);
    expect(columns).toEqual([
      { name: "id", type: "integer" },
      { name: "fecha", type: "date" },
      { name: "hora", type: "time" },
      { name: "cliente", type: "text" },
      { name: "monto", type: "decimal" },
      // The spreadsheet saved the booleans as 1 and 0, without boolean format: they are numbers.
      { name: "pagado", type: "integer" },
      { name: "doble", type: "decimal" },
      { name: "registrada", type: "datetime" },
      { name: "nota", type: "text" },
    ]);
    // The blank row between the second and the third is not a row.
    expect(rows).toEqual([
      [
        1,
        "2031-03-15",
        "09:30:00",
        "Ana Ruiz",
        "100.5",
        1,
        "201",
        "2031-03-15T09:30:00",
        "con, coma",
      ],
      [2, "2031-03-16", "14:05:30", "Beto Gil", "200", 0, "400", "2031-03-16T14:05:00", null],
      [
        3,
        "2031-04-01",
        "23:59:59",
        "Carla Peña",
        "0.25",
        1,
        "0.5",
        "2031-04-01T23:59:00",
        'dice "hola" & <adiós>',
      ],
    ]);
  });

  it("una hoja oculta se lee si se nombra, y una sin valores no tiene filas", async () => {
    const hidden = await readBook(bytes, { sheet: "Notas", header: false });
    expect(hidden.rows).toEqual([["no se lee"]]);
    const empty = await failure(readBook(bytes, { sheet: "Vacía" }));
    expect(empty.message).toBe("The file has no rows");
    expect(empty.sourceMessage).toBe("the sheet has no values");
  });

  it("una hoja que no está se dice, sin adivinar por mayúsculas", async () => {
    const error = await failure(readBook(bytes, { sheet: "ventas" }));
    expect(error.message).toBe("The workbook has no sheet with that name");
    expect(error.errorClass).toBe("configuration");
  });
});

// ── Dates ──────────────────────────────────────────────────────────────────────────────

describe("las fechas de un libro", () => {
  it("se reconocen por el formato de la celda", () => {
    const cases: [string, ReturnType<typeof formatKind>][] = [
      ["General", null],
      ["0.00", null],
      ["#,##0.00 €", null],
      ["0.00E+00", null],
      ['"Total: "0.00', null],
      ['0 "días"', null],
      ["[Red]0.00;[Blue]-0.00", null],
      ["yyyy-mm-dd", "date"],
      ["dd/mm/yyyy", "date"],
      ["[$-409]mmmm d, yyyy", "date"],
      ["mmm-yy", "date"],
      ["yyyy/mm/dd\\ hh:mm", "datetime"],
      ["d/m/yyyy h:mm AM/PM", "datetime"],
      ["hh:mm:ss", "time"],
      ["h:mm AM/PM", "time"],
      ["mm:ss.0", "time"],
      ["[h]:mm:ss", "elapsed"],
      ["[mm]:ss", "elapsed"],
      ['[Red]"vence el "dd/mm', "date"],
    ];
    for (const [code, kind] of cases) expect(formatKind(code), code).toBe(kind);
  });

  it("se cuentan desde 1900, con su 29 de febrero que no existió, o desde 1904", () => {
    expect(serialText(1, "date", false)).toBe("1900-01-01");
    expect(serialText(59, "date", false)).toBe("1900-02-28");
    expect(serialText(60, "date", false)).toBeNull();
    expect(serialText(61, "date", false)).toBe("1900-03-01");
    expect(serialText(0, "date", false)).toBeNull();
    expect(serialText(serialOf("2031-03-15"), "date", false)).toBe("2031-03-15");
    expect(serialText(0, "date", true)).toBe("1904-01-01");
    expect(serialText(serialOf("2031-03-15") - 1462, "date", true)).toBe("2031-03-15");
    expect(serialText(2_958_465, "date", false)).toBe("9999-12-31");
    expect(serialText(2_958_466, "date", false)).toBeNull();
    expect(serialText(-1, "date", false)).toBeNull();
  });

  it("las horas salen al milisegundo, y un tiempo transcurrido pasa de 24 horas", () => {
    expect(serialText(0.5, "time", false)).toBe("12:00:00");
    expect(serialText(0.999988425925926, "time", false)).toBe("23:59:59");
    expect(serialText(1.25, "time", false)).toBe("06:00:00");
    expect(serialText(1.5, "elapsed", false)).toBe("36:00:00");
    expect(serialText(serialOf("2031-03-15T09:30:00.250"), "datetime", false)).toBe(
      "2031-03-15 09:30:00.250",
    );
    // What the spreadsheet saves with 15 digits gives the exact time.
    expect(serialText(47922.3958333333, "datetime", false)).toBe("2031-03-15 09:30:00");
  });

  it("un libro que cuenta desde 1904 da las mismas fechas", async () => {
    const date = (number: number) => ({ number, format: "yyyy-mm-dd" });
    const serial = serialOf("2031-03-15");
    const from1900 = await readBook(oneSheet([["fecha"], [date(serial)]]));
    const from1904 = await readBook(
      book([{ name: "Hoja1", rows: [["fecha"], [date(serial - 1462)]] }], { date1904: true }),
    );
    expect(from1904).toEqual(from1900);
    expect(from1904.rows).toEqual([["2031-03-15"]]);
  });

  it("un número con formato de fecha que no es una fecha queda como número", async () => {
    const { columns, rows } = await readBook(
      oneSheet([
        ["valor"],
        [{ number: 60, format: "yyyy-mm-dd" }],
        [{ number: -3, format: "yyyy-mm-dd" }],
      ]),
    );
    expect(columns[0]?.type).toBe("integer");
    expect(rows).toEqual([[60], [-3]]);
  });

  it("un tiempo transcurrido de más de un día es texto, como en un CSV", async () => {
    const { columns, rows } = await readBook(
      oneSheet([
        ["duracion"],
        [{ number: 0.25, format: "[h]:mm:ss" }],
        [{ number: 1.5, format: "[h]:mm:ss" }],
      ]),
    );
    expect(columns[0]?.type).toBe("text");
    expect(rows).toEqual([["06:00:00"], ["36:00:00"]]);
  });
});

// ── Texts, formulas and odd cells ──────────────────────────────────────────────────────

describe("lo que trae cada celda", () => {
  it("textos en línea, fórmulas con su resultado guardado, errores y celdas sin valor", async () => {
    const { columns, rows } = await readBook(
      oneSheet([
        ["texto", "calculado", "palabra", "error", "sin_resultado"],
        [
          { inline: "en línea" },
          { formula: "A1*2", cached: 42 },
          { formula: 'CONCAT("a","b")', cached: "ab" },
          { error: "#DIV/0!" },
          { formula: "B2+1", cached: null },
        ],
        [
          { inline: "  con espacios  " },
          { formula: "A1*2", cached: 43 },
          "c",
          { error: "#N/A" },
          null,
        ],
      ]),
    );
    expect(columns.map((column) => column.type)).toEqual([
      "text",
      "integer",
      "text",
      "text",
      "text",
    ]);
    expect(rows).toEqual([
      ["en línea", 42, "ab", "#DIV/0!", null],
      ["  con espacios  ", 43, "c", "#N/A", null],
    ]);
  });

  it("a shared text cell without an index is empty, not the first shared text", async () => {
    // `A1` holds the text 0 of the workbook: the one an empty index must not be read as.
    const real = '<c r="A1" t="s"><v>0</v></c>';
    for (const empty of ["<v></v>", "<v/>", "<v>  \n </v>", '<v xml:space="preserve"> </v>', ""]) {
      const cell = (reference: string) => `<c r="${reference}" t="s">${empty}</c>`;
      // Before, between and after cells with a value, and alone in its row.
      const rows = [
        `<row r="1">${real}<c r="B1"><v>1</v></c></row>`,
        `<row r="2">${cell("A2")}<c r="B2"><v>2</v></c></row>`,
        `<row r="3">${cell("A3")}</row>`,
        `<row r="4"><c r="A4" t="s"><v> 0 </v></c>${cell("B4")}</row>`,
      ];
      const sheet = `<?xml version="1.0"?><worksheet ${MAIN_NS}><sheetData>${rows.join("")}</sheetData></worksheet>`;
      // The workbook has one shared text; the sheet is written by hand.
      const bytes = book([{ name: "Hoja1", rows: [["North"]] }], {
        extraParts: { "xl/worksheets/sheet1.xml": sheet },
      });
      const read = await readBook(bytes, { header: false });
      expect(read.rows, empty).toEqual([
        ["North", 1],
        [null, 2],
        ["North", null],
      ]);
    }
  });

  it("los escapes de la planilla se resuelven, y un escape escrito como texto queda tal cual", async () => {
    const { rows } = await readBook(
      oneSheet([
        ["nota"],
        ["primera\r\nsegunda"],
        ["dice _x000D_ literal"],
        [{ inline: "tab\tcontrol\u0001" }],
      ]),
    );
    expect(rows).toEqual([
      ["primera\r\nsegunda"],
      ["dice _x000D_ literal"],
      ["tab\tcontrol\u0001"],
    ]);
    expect(xmlText("_x000D_")).toBe("_x005F_x000D_");
  });

  it("un texto con formato por partes se junta, y su lectura fonética no es parte del valor", async () => {
    const strings = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>cliente</t></si><si><r><rPr><b/></rPr><t>Ana </t></r><r><t xml:space="preserve">Ruiz</t></r><rPh sb="0" eb="3"><t>ana</t></rPh><phoneticPr fontId="1"/></si></sst>`;
    const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c></row></sheetData></worksheet>`;
    const bytes = book([{ name: "Hoja1", rows: [] }], {
      extraParts: { "xl/sharedStrings.xml": strings, "xl/worksheets/sheet1.xml": sheet },
    });
    expect((await readBook(bytes)).rows).toEqual([["Ana Ruiz"]]);
  });

  it("los prefijos y las celdas sin referencia se leen como las demás", async () => {
    const sheet = `<?xml version="1.0" encoding="UTF-8"?><x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData><x:row><x:c t="inlineStr"><x:is><x:t>id</x:t></x:is></x:c><x:c t="inlineStr"><x:is><x:t>activo</x:t></x:is></x:c></x:row><x:row><x:c><x:v>1</x:v></x:c><x:c t="b"><x:v>1</x:v></x:c></x:row><x:row><x:c><x:v>2</x:v></x:c><x:c t="b"><x:v>0</x:v></x:c></x:row></x:sheetData></x:worksheet>`;
    const bytes = book([{ name: "Hoja1", rows: [] }], {
      extraParts: { "xl/worksheets/sheet1.xml": sheet },
    });
    const { columns, rows } = await readBook(bytes);
    expect(columns).toEqual([
      { name: "id", type: "integer" },
      { name: "activo", type: "boolean" },
    ]);
    expect(rows).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  it("una fila sin valores no es una fila, y un error nombra la fila de la hoja", async () => {
    const bytes = oneSheet([["id"], [1], [null], ["dos"]], [1, 2, 5, 9]);
    const { rows } = await readBook(bytes, {}, { typeOverrides: { id: "text" } });
    expect(rows).toEqual([["1"], ["dos"]]);
    const error = await failure(readBook(bytes, {}, { typeOverrides: { id: "integer" } }));
    expect(error.sourceMessage).toContain("row 9");
  });
});

// ── Which sheet ────────────────────────────────────────────────────────────────────────

describe("la hoja que se lee", () => {
  const sheets: WorkbookSheet[] = [
    { name: "Gráfico", rows: [], chart: true },
    { name: "Borrador", rows: [["no"], ["se lee"]], hidden: true },
    { name: "Ventas", rows: [["id"], [1]] },
    { name: "Compras", rows: [["id"], [2]] },
  ];

  it("sin nombrarla, la primera visible con celdas; nombrada, esa", async () => {
    const bytes = book(sheets);
    expect((await readBook(bytes)).rows).toEqual([[1]]);
    expect((await readBook(bytes, { sheet: "Compras" })).rows).toEqual([[2]]);
    expect((await readBook(bytes, { sheet: "Borrador" })).rows).toEqual([["se lee"]]);
  });

  it("una hoja de gráficos no tiene celdas, y un libro sin hojas visibles con celdas tampoco", async () => {
    const chart = await failure(readBook(book(sheets), { sheet: "Gráfico" }));
    expect(chart.message).toBe("That sheet has no cells");
    const none = await failure(
      readBook(book([sheets[0], sheets[1]].filter((s) => s !== undefined))),
    );
    expect(none.message).toBe("The workbook has no sheet with cells");
  });
});

// ── What is not read, and the caps ─────────────────────────────────────────────────────

describe("lo que no es un libro que se lea", () => {
  it("un texto, un zip que no es un libro o uno al que le falta su documento", async () => {
    const text = await failure(readBook(new TextEncoder().encode("id,nombre\n1,Ana\n")));
    expect(text.message).toBe("The file is not an Excel workbook");
    const { zipBytes } = await import("./testing/workbook");
    const other = await failure(readBook(zipBytes({ "notas.txt": "hola" })));
    expect(other.message).toBe("The file is not an Excel workbook");
    const broken = book([{ name: "Hoja1", rows: [["id"]] }], {
      extraParts: { "xl/workbook.xml": new Uint8Array(0) },
    });
    expect((await failure(readBook(broken))).message).toBe("The workbook is damaged");
  });

  it("una parte que declara un tipo de documento no se lee, y sus entidades no crecen", async () => {
    const sheet = `<?xml version="1.0"?><!DOCTYPE lol [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c t="inlineStr"><is><t>&b;</t></is></c></row></sheetData></worksheet>`;
    const bytes = book([{ name: "Hoja1", rows: [] }], {
      extraParts: { "xl/worksheets/sheet1.xml": sheet },
    });
    const error = await failure(readBook(bytes));
    expect(error.message).toBe("The workbook is damaged");
    expect(error.sourceMessage).toContain("document type");
  });

  it("un libro más pesado que lo que se puede leer se rechaza antes de leerlo", async () => {
    const bytes = oneSheet([["id"], [1]]);
    const error = await failure(readBook(bytes, {}, { limits: { maxBytesRead: 100 } }));
    expect(error.message).toBe("The workbook is larger than this reader holds");
    // Even if it does not say its size (a remote file says 0 while it does not know): it is cut on
    // passing it.
    const unsized: UploadedContent = {
      name: "libro.xlsx",
      size: 0,
      async *stream() {
        yield bytes;
      },
    };
    const again = await failure(readBook(unsized, {}, { limits: { maxBytesRead: 100 } }));
    expect(again.message).toBe("The workbook is larger than this reader holds");
  });

  it("un valor más largo que el tope, o pasada la última columna, se rechaza", async () => {
    const long = await failure(readBook(oneSheet([["nota"], ["x".repeat(MAX_CELL_CHARS + 1)]])));
    expect(long.message).toBe("A value is longer than allowed");
    const row: WorkbookCell[] = new Array<WorkbookCell>(MAX_ROW_CELLS + 1).fill(null);
    row[MAX_ROW_CELLS] = "lejos";
    const wide = await failure(readBook(oneSheet([["id"], row])));
    expect(wide.message).toBe("A row has more values than allowed");
    expect(wide.sourceMessage).toContain(`column ${MAX_ROW_CELLS}`);
    expect(columnLetters(MAX_ROW_CELLS)).toBe("ALM");
  });

  it("un trecho del XML sin etiquetas más largo que el tope no se junta en memoria", async () => {
    const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><nada>${"x".repeat(MAX_MARKUP_RUN_CHARS + 10)}</nada></sheetPr><sheetData/></worksheet>`;
    const bytes = book([{ name: "Hoja1", rows: [] }], {
      extraParts: { "xl/worksheets/sheet1.xml": sheet },
    });
    const error = await failure(readBook(bytes));
    expect(error.message).toBe("A value is longer than allowed");
  });

  it("más textos distintos que el tope se rechaza", async () => {
    const items = "<si><t>a</t></si>".repeat(MAX_SHARED_STRINGS + 1);
    const strings = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${items}</sst>`;
    const bytes = book([{ name: "Hoja1", rows: [["id"], [1]] }], {
      extraParts: { "xl/sharedStrings.xml": strings },
    });
    const error = await failure(readBook(bytes));
    expect(error.message).toBe("The workbook is larger than this reader holds");
    expect(error.sourceMessage).toContain("distinct texts");
  }, 60_000);
});

// ── Review of task 22 ──────────────────────────────────────────────────────────────────

const MAIN_NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';

/** A workbook whose only sheet is this XML. */
const bookWithSheet = (sheetXml: string, options: { stored?: boolean } = {}) =>
  book([{ name: "Hoja1", rows: [] }], {
    ...options,
    extraParts: { "xl/worksheets/sheet1.xml": sheetXml },
  });

/** Changes in the workbook the first appearance of a text for another of the same length. */
function withBytesChanged(bytes: Uint8Array, from: string, to: string): Uint8Array {
  const at = Buffer.from(bytes).indexOf(Buffer.from(from));
  if (at < 0 || from.length !== to.length) throw new Error("the text to change is not there");
  const out = Uint8Array.from(bytes);
  out.set(Buffer.from(to), at);
  return out;
}

/** Changes, in the zip index, what it says of a part: adds `add` to the field that is at `field`. */
function withIndexChanged(
  bytes: Uint8Array,
  part: string,
  field: "crc" | "size",
  add: number,
): Uint8Array {
  const out = Buffer.from(Uint8Array.from(bytes));
  const name = Buffer.from(part);
  for (
    let at = out.indexOf("PK\u0001\u0002");
    at >= 0;
    at = out.indexOf("PK\u0001\u0002", at + 4)
  ) {
    if (!out.subarray(at + 46, at + 46 + out.readUInt16LE(at + 28)).equals(name)) continue;
    const where = at + (field === "crc" ? 16 : 24);
    out.writeUInt32LE((out.readUInt32LE(where) + add) >>> 0, where);
    return out;
  }
  throw new Error("the part is not in the index");
}

describe("una hoja dañada no da una tabla", () => {
  const rows: WorkbookCell[][] = [
    ["id", "monto"],
    [1, 4242],
    [2, 7],
  ];
  const CHOSEN = { id: "integer", monto: "integer" } as const;

  it("un dígito cambiado en la hoja se nota en su CRC-32, se infieran los tipos o no", async () => {
    const good = book([{ name: "Hoja1", rows }], { stored: true });
    expect((await readBook(good)).rows).toEqual([
      [1, 4242],
      [2, 7],
    ]);
    const bad = withBytesChanged(good, "<v>4242</v>", "<v>9242</v>");
    for (const typeOverrides of [{}, CHOSEN]) {
      const error = await failure(readBook(bad, {}, { typeOverrides }));
      expect(error.message).toBe("The workbook is damaged");
      expect(error.sourceMessage).toContain("does not match its checksum");
    }
  });

  it("una hoja que no pesa lo que dice su índice, o con otro CRC-32, tampoco", async () => {
    const good = book([{ name: "Hoja1", rows }]);
    const part = "xl/worksheets/sheet1.xml";
    const longer = await failure(readBook(withIndexChanged(good, part, "size", 1)));
    expect(longer.message).toBe("The workbook is damaged");
    expect(longer.sourceMessage).toContain("is not the size its index says");
    const other = await failure(
      readBook(withIndexChanged(good, part, "crc", 1), {}, { typeOverrides: CHOSEN }),
    );
    expect(other.sourceMessage).toContain("does not match its checksum");
  });

  it("lo que sigue a las celdas no se lee como XML, pero cuenta para el CRC-32", async () => {
    // A long tail, of several pieces of the part, and the change in its last stretch: the part is
    // walked to the end, not only up to the piece following the cells.
    const filler = '<mergeCell ref="A1:B1"/>'.repeat(20_000);
    const tail = `<mergeCells>${filler}</mergeCells><no cierra`;
    const sheet = `<?xml version="1.0"?><worksheet ${MAIN_NS}><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2"><v>2</v></c></row></sheetData>${tail}`;
    for (const stored of [true, false]) {
      const good = bookWithSheet(sheet, { stored });
      expect((await readBook(good, { header: false })).rows).toEqual([[1], [2]]);
      const bad = stored
        ? withBytesChanged(good, "<no cierra", "<si cierra")
        : withIndexChanged(good, "xl/worksheets/sheet1.xml", "crc", 1);
      const error = await failure(readBook(bad, { header: false }));
      expect(error.sourceMessage, stored ? "stored" : "deflated").toContain(
        "does not match its checksum",
      );
    }
  });
});

describe("el XML se le da al lector de a pedazos sin dañar lo que cae en un borde", () => {
  // Review of task 22. The cut into pieces of `XML_PUSH_CHARS` falls anywhere: it may separate the
  // two halves of a character that takes two places (one outside the basic plane), or a carriage
  // return from its line break. Before cutting that way, the XML reader received what the decoder
  // delivered, which never separates those halves.
  const SMILE = "\u{1F600}";
  const HIGH = SMILE.charCodeAt(0);
  const LOW = SMILE.charCodeAt(1);

  /**
   * What the cut into pieces receives: the text of the first push of a part's decompressor. It is
   * built with the same functions the reader uses (`zipEntries`, `entryContent`).
   */
  function firstPush(bytes: Uint8Array, part: string): string {
    const entry = zipEntries(bytes).get(part);
    if (entry === undefined) throw new Error("the part is not in the workbook");
    const first = entryContent(bytes, entry, Number.MAX_SAFE_INTEGER).next();
    if (first.done === true) throw new Error("the part is empty");
    return new TextDecoder("utf-8").decode(first.value, { stream: true });
  }

  /** An XML whose `mark` starts `shift` places before the first edge between pieces. */
  function around(before: string, mark: string, after: string, shift: number) {
    const fill = "a".repeat(XML_PUSH_CHARS - shift - before.length);
    const value = `${fill}${mark}${"b".repeat(50)}`;
    return { xml: `${before}${value}${after}`, value };
  }

  const SHEET_HEAD = `<?xml version="1.0"?><worksheet ${MAIN_NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>`;
  const SHEET_TAIL = "</t></is></c></row></sheetData></worksheet>";
  const STRINGS_HEAD = `<?xml version="1.0"?><sst ${MAIN_NS}><si><t>`;
  const STRINGS_TAIL = "</t></si></sst>";
  const SHEET_PART = "xl/worksheets/sheet1.xml";
  const STRINGS_PART = "xl/sharedstrings.xml";

  it("un carácter de dos lugares partido justo en el borde se lee entero, en la hoja y en los textos", async () => {
    // With `shift` 1, the first half is the last place of a piece and the second the first of the
    // next. With 0 and 2 the character stays whole on one side or the other; with 3 and -1, far
    // away.
    for (const shift of [-1, 0, 1, 2, 3]) {
      const inSheet = around(SHEET_HEAD, SMILE, SHEET_TAIL, shift);
      const sheetBook = bookWithSheet(inSheet.xml);
      const inStrings = around(STRINGS_HEAD, SMILE, STRINGS_TAIL, shift);
      const stringsBook = book([{ name: "Hoja1", rows: [] }], {
        extraParts: {
          "xl/sharedStrings.xml": inStrings.xml,
          "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet ${MAIN_NS}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>`,
        },
      });
      // The test is only worth something if the cut falls where it says: what really arrives is
      // looked at.
      for (const [bytes, part] of [
        [sheetBook, SHEET_PART],
        [stringsBook, STRINGS_PART],
      ] as const) {
        const pushed = firstPush(bytes, part);
        expect(pushed.length, `${part} ${shift}`).toBeGreaterThan(XML_PUSH_CHARS + 2);
        expect(pushed.charCodeAt(XML_PUSH_CHARS - shift), `${part} ${shift}`).toBe(HIGH);
        expect(pushed.charCodeAt(XML_PUSH_CHARS - shift + 1), `${part} ${shift}`).toBe(LOW);
      }
      const fromSheet = await readBook(sheetBook, { header: false });
      expect(fromSheet.rows[0]?.[0] === inSheet.value, `sheet ${shift}`).toBe(true);
      const fromStrings = await readBook(stringsBook, { header: false });
      expect(fromStrings.rows[0]?.[0] === inStrings.value, `strings ${shift}`).toBe(true);
    }
  });

  it("un retorno de carro y su salto de línea partidos en el borde dan un solo salto", async () => {
    for (const shift of [0, 1, 2]) {
      const inSheet = around(SHEET_HEAD, "\r\n", SHEET_TAIL, shift);
      const bytes = bookWithSheet(inSheet.xml);
      const pushed = firstPush(bytes, SHEET_PART);
      expect(pushed.charCodeAt(XML_PUSH_CHARS - shift), `${shift}`).toBe(13);
      expect(pushed.charCodeAt(XML_PUSH_CHARS - shift + 1), `${shift}`).toBe(10);
      const read = await readBook(bytes, { header: false });
      // XML reads a carriage return with its line feed as a single line break.
      expect(read.rows[0]?.[0] === inSheet.value.replace("\r\n", "\n"), `${shift}`).toBe(true);
    }
  });
});

describe("los demás topes y reglas del lector", () => {
  it("una fila que pesa más que el tope se rechaza, aunque repita un mismo texto compartido", async () => {
    const big = "x".repeat(MAX_CELL_CHARS);
    const cells = Math.floor(MAX_ROW_CHARS / MAX_CELL_CHARS) + 1;
    const fits = await readBook(
      oneSheet([new Array<WorkbookCell>(cells - 1).fill(big)]),
      { header: false },
      { limits: { maxRows: 1 } },
    );
    expect(fits.rows).toHaveLength(1);
    const error = await failure(
      readBook(oneSheet([["id"], new Array<WorkbookCell>(cells).fill(big)])),
    );
    expect(error.message).toBe("A row is longer than allowed");
    expect(error.sourceMessage).toContain("row 2 of the sheet");
  }, 60_000);

  it("los textos compartidos que suman más que el tope se rechazan", async () => {
    const count = Math.floor(MAX_SHARED_STRING_CHARS / MAX_CELL_CHARS) + 1;
    const rows: WorkbookCell[][] = [["nota"]];
    for (let index = 0; index < count; index += 1) {
      rows.push([`${index}`.padStart(8, "0") + "x".repeat(MAX_CELL_CHARS - 8)]);
    }
    const error = await failure(readBook(oneSheet(rows)));
    expect(error.message).toBe("The workbook is larger than this reader holds");
    expect(error.sourceMessage).toContain("add up to more than");
  }, 120_000);

  it("más formatos de celda que el tope se rechazan", async () => {
    const styles = (count: number) =>
      `<?xml version="1.0"?><styleSheet ${MAIN_NS}><cellXfs>${'<xf numFmtId="0"/>'.repeat(count)}</cellXfs></styleSheet>`;
    const withStyles = (count: number) =>
      book([{ name: "Hoja1", rows: [["id"], [1]] }], {
        extraParts: { "xl/styles.xml": styles(count) },
      });
    expect((await readBook(withStyles(MAX_CELL_STYLES))).rows).toEqual([[1]]);
    const error = await failure(readBook(withStyles(MAX_CELL_STYLES + 1)));
    expect(error.message).toBe("The workbook is larger than this reader holds");
    expect(error.sourceMessage).toContain("cell formats");
  }, 60_000);

  it("un valor escrito en la celda, o en línea, más largo que el tope se rechaza", async () => {
    const long = "7".repeat(MAX_CELL_CHARS + 1);
    for (const cell of [
      `<c r="A1"><v>${long}</v></c>`,
      `<c r="A1" t="str"><v>${long}</v></c>`,
      `<c r="A1" t="inlineStr"><is><t>${long}</t></is></c>`,
    ]) {
      const sheet = `<?xml version="1.0"?><worksheet ${MAIN_NS}><sheetData><row r="1">${cell}</row></sheetData></worksheet>`;
      const error = await failure(readBook(bookWithSheet(sheet), { header: false }));
      expect(error.message, cell.slice(0, 30)).toBe("A value is longer than allowed");
    }
  });

  it("una referencia de celda que no existe, o un texto que el libro no tiene, es un libro dañado", async () => {
    const sheetOf = (cell: string) =>
      `<?xml version="1.0"?><worksheet ${MAIN_NS}><sheetData><row r="1">${cell}</row></sheetData></worksheet>`;
    for (const reference of ["XFE1", "AAAA1", "A", "1A", "A1:B2", ""]) {
      const error = await failure(
        readBook(bookWithSheet(sheetOf(`<c r="${reference}"><v>1</v></c>`)), { header: false }),
      );
      expect(error.message, reference).toBe("The workbook is damaged");
      expect(error.sourceMessage, reference).toContain("reference that is not valid");
    }
    // The last cell of a sheet exists, but passes the width loaded.
    const last = await failure(
      readBook(bookWithSheet(sheetOf('<c r="XFD1048576"><v>1</v></c>')), { header: false }),
    );
    expect(last.message).toBe("A row has more values than allowed");
    for (const index of ["5", "-1", "1.5", "x"]) {
      const error = await failure(
        readBook(bookWithSheet(sheetOf(`<c r="A1" t="s"><v>${index}</v></c>`)), { header: false }),
      );
      expect(error.sourceMessage, index).toContain("points to a text the workbook does not have");
    }
  });
});

describe("lo que el lector de XML guarda tiene tope", () => {
  // One `<` every two characters: counting by the `<`, no stretch passes two.
  const junk = "x<".repeat(MAX_MARKUP_RUN_CHARS / 2 + XML_PUSH_CHARS);

  for (const [what, xml] of [
    ["un comentario", `<!--${junk}-->`],
    ["una sección CDATA", `<nada><![CDATA[${junk}]]></nada>`],
    ["una instrucción", `<?nada ${junk}?>`],
  ] as const) {
    it(`${what} que pasa el tope no se junta en memoria, tenga los < que tenga`, async () => {
      const sheet = `<?xml version="1.0"?><worksheet ${MAIN_NS}><sheetPr>${xml}</sheetPr><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`;
      const error = await failure(readBook(bookWithSheet(sheet), { header: false }));
      expect(error.message).toBe("A value is longer than allowed");
    });
  }

  it("un comentario, una sección CDATA o una instrucción de tamaño normal se leen", async () => {
    const sheet = `<?xml version="1.0"?><?nada a<b?><worksheet ${MAIN_NS}><!-- a < b --><sheetData><row r="1"><c r="A1" t="str"><v><![CDATA[a<b]]></v></c></row></sheetData></worksheet>`;
    expect((await readBook(bookWithSheet(sheet), { header: false })).rows).toEqual([["a<b"]]);
  });

  it("elementos anidados más hondo que el tope no se leen", async () => {
    const nested = (depth: number) =>
      `<?xml version="1.0"?><worksheet ${MAIN_NS}><sheetPr>${"<a>".repeat(depth)}${"</a>".repeat(depth)}</sheetPr><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`;
    // `worksheet` and `sheetPr` are two levels.
    const fits = await readBook(bookWithSheet(nested(MAX_XML_DEPTH - 2)), { header: false });
    expect(fits.rows).toEqual([[1]]);
    for (const depth of [MAX_XML_DEPTH - 1, 200_000]) {
      const error = await failure(readBook(bookWithSheet(nested(depth)), { header: false }));
      expect(error.message).toBe("The workbook uses a form this reader does not read");
      expect(error.sourceMessage).toContain(`deeper than ${MAX_XML_DEPTH} levels`);
    }
    // Also in a part that describes the workbook.
    const styles = `<?xml version="1.0"?><styleSheet ${MAIN_NS}>${"<a>".repeat(200_000)}</styleSheet>`;
    const inStyles = book([{ name: "Hoja1", rows: [["id"], [1]] }], {
      extraParts: { "xl/styles.xml": styles },
    });
    expect((await failure(readBook(inStyles))).sourceMessage).toContain("deeper than");
  });

  it("los atributos de los elementos abiertos a la vez suman contra el tope", async () => {
    // Each element stays under the cap of a stretch, but open at once they pass it together.
    const each = MAX_MARKUP_RUN_CHARS / 8;
    const element = `<a x="${"y".repeat(each)}">`;
    const sheet = `<?xml version="1.0"?><worksheet ${MAIN_NS}><sheetPr>${element.repeat(10)}${"</a>".repeat(10)}</sheetPr><sheetData/></worksheet>`;
    const error = await failure(readBook(bookWithSheet(sheet)));
    expect(error.message).toBe("A value is longer than allowed");
    // The same ones, one after another, are not kept at once.
    const flat = `<?xml version="1.0"?><worksheet ${MAIN_NS}><sheetPr>${`${element}</a>`.repeat(10)}</sheetPr><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`;
    expect((await readBook(bookWithSheet(flat), { header: false })).rows).toEqual([[1]]);
  });

  it("los lotes de filas no dependen del tamaño en que sale lo descomprimido", async () => {
    // Rows with a single value in column one thousand: very little XML per row, and a thousand
    // places each.
    const row = `<row><c r="${columnLetters(MAX_ROW_CELLS - 1)}1"><v>1</v></c></row>`;
    const count = 60_000;
    const sheet = `<?xml version="1.0"?><worksheet ${MAIN_NS}><sheetData>${row.repeat(count)}</sheetData></worksheet>`;
    const signal = new AbortController().signal;
    const opened = await openSheet({
      upload: uploadedWorkbook("libro.xlsx", bookWithSheet(sheet)),
      sheet: null,
      signal,
    });
    let total = 0;
    let largest = 0;
    for await (const batch of opened.rows(signal)) {
      total += batch.length;
      largest = Math.max(largest, batch.length);
      for (const { cells, chars } of batch) {
        expect(cells).toHaveLength(MAX_ROW_CELLS);
        // Like a CSV line: the value and one separator per place.
        if (chars !== MAX_ROW_CELLS + 1) throw new Error(`a row weighs ${chars}`);
      }
    }
    expect(total).toBe(count);
    // A batch and, at most, the rows that fit in one more piece.
    expect(largest).toBeLessThanOrEqual(PARSED_BATCH_ROWS + Math.ceil(XML_PUSH_CHARS / row.length));
  }, 60_000);
});

describe("una hoja grande", () => {
  it("cede el turno: una cancelación corta la lectura en el primer turno que cede", async () => {
    const rows: WorkbookCell[][] = [["id", "cliente", "monto", "nota"]];
    for (let index = 1; index <= 200_000; index += 1) {
      rows.push([index, `cliente ${index % 300}`, index / 4, `nota ${index}`]);
    }
    const bytes = oneSheet(rows);
    const controller = new AbortController();
    const reason = new Error("cancelada a propósito");
    // Without a clock (review of task 22, ADR 0042): the cancellation is left for the first turn
    // the read yields. All the read does is memory work: if it yielded none, it would finish whole
    // before the cancellation ran, and would not fail. That way the test does not depend on how
    // long the machine takes to read the sheet.
    let delivered = 0;
    const reading = readBook(bytes, {}, { signal: controller.signal }).then(
      (read) => {
        delivered = read.rows.length;
        return null;
      },
      (caught: unknown) => caught,
    );
    setImmediate(() => controller.abort(reason));
    expect(await reading).toBe(reason);
    expect(delivered).toBe(0);
    // Without canceling, the same sheet is read whole.
    const whole = await readBook(bytes);
    expect(whole.rows).toHaveLength(200_000);
  }, 120_000);
});

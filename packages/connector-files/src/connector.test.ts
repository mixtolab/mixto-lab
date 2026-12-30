import {
  type ColumnInfo,
  type CommonType,
  type ExecutionLimits,
  type ReadRequest,
  type ResourceOptionsOf,
  type ResultCursor,
  type Row,
  readStoredResourceOptions,
  SourceError,
  type UploadedContent,
} from "@mixto/connectors";
import { createTestContext } from "@mixto/connectors/testing";
import { MAX_BATCH_CHARS, MAX_ROW_CHARS } from "@mixto/source-kit/limits";
import { describe, expect, it } from "vitest";
import { createFilesConnector } from "./connector";
import { FILES_MANIFEST } from "./manifest";
import { csvText, uploadedBytes, uploadedText, uploadedWorkbook, workbookBytes } from "./testing";

/** The read options with the manifest's default values, as the contract delivers them. */
const DEFAULT_OPTIONS = {
  delimiter: "auto",
  header: true,
  encoding: "utf-8",
  decimalSeparator: "auto",
  dateOrder: "auto",
  flattenDepth: 3,
} as const;

type ReadOptions = ResourceOptionsOf<typeof FILES_MANIFEST>;

const LIMITS: ExecutionLimits = { maxRows: 1_000_000, maxBatchRows: 1000, timeoutMs: 60_000 };

interface Read {
  columns: ColumnInfo[];
  rows: Row[];
}

async function readWith(
  upload: UploadedContent,
  extra: Partial<Pick<ReadRequest, "typeOverrides">> & {
    options?: Record<string, string | number | boolean>;
    limits?: Partial<ExecutionLimits>;
    signal?: AbortSignal;
  } = {},
): Promise<Read> {
  const cursor = await openWith(upload, extra);
  const rows: Row[] = [];
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      rows.push(...batch);
    }
  } finally {
    await cursor.close();
  }
  return { columns: [...cursor.columns], rows };
}

async function openWith(
  upload: UploadedContent,
  extra: Parameters<typeof readWith>[1] = {},
): Promise<ResultCursor> {
  const connector = createFilesConnector();
  const session = await connector.open({}, createTestContext());
  const cursor = await session.read(
    {
      options: { ...DEFAULT_OPTIONS, ...extra.options } as ReadOptions,
      upload,
      ...(extra.typeOverrides ? { typeOverrides: extra.typeOverrides } : {}),
      limits: { ...LIMITS, ...extra.limits },
    },
    { signal: extra.signal ?? new AbortController().signal },
  );
  return cursor;
}

const typesOf = (read: Read): CommonType[] => read.columns.map((column) => column.type);

describe("manifiesto", () => {
  it("declara la familia de archivos con su subida", () => {
    expect(FILES_MANIFEST.family).toBe("tabular");
    expect(FILES_MANIFEST.resource.upload.extensions).toEqual([
      "csv",
      "tsv",
      "txt",
      "xlsx",
      "json",
      "jsonl",
      "ndjson",
    ]);
    // A workbook is not text: the platform does not check it as text on upload.
    expect(FILES_MANIFEST.resource.upload.text.map((entry) => entry.extension)).toEqual([
      "csv",
      "tsv",
      "txt",
      "json",
      "jsonl",
      "ndjson",
    ]);
    expect(createFilesConnector().manifest.id).toBe("files");
  });

  it("lo guardado con la versión 1, sin hoja, se lee igual en la de hoy", () => {
    expect(FILES_MANIFEST.settingsVersion).toBe(5);
    const stored = {
      delimiter: "semicolon",
      header: false,
      encoding: "utf-8",
      decimalSeparator: "comma",
    };
    const read = readStoredResourceOptions(createFilesConnector(), {
      settingsVersion: 1,
      values: stored,
    });
    expect(read).toMatchObject(stored);
    expect(read.sheet).toBeUndefined();
  });

  it("lo guardado con la versión 2, sin lo de JSON, toma los valores por defecto", () => {
    const stored = { delimiter: "tab", header: true, sheet: "Ventas" };
    const read = readStoredResourceOptions(createFilesConnector(), {
      settingsVersion: 2,
      values: stored,
    });
    expect(read).toMatchObject({ ...stored, flattenDepth: 3 });
    expect(read.recordsPath).toBeUndefined();
  });

  it("lo guardado antes de la versión 4 se sigue leyendo como entonces, salvo la coma elegida", () => {
    const upgraded = (settingsVersion: number, values: Record<string, string>) =>
      readStoredResourceOptions(createFilesConnector(), { settingsVersion, values });
    // «Punto» came set: nobody knows whether it was chosen.
    for (const version of [1, 2, 3]) {
      expect(upgraded(version, { decimalSeparator: "point" })).toMatchObject({
        decimalSeparator: "plain",
        dateOrder: "iso",
      });
    }
    expect(upgraded(3, {})).toMatchObject({ decimalSeparator: "plain", dateOrder: "iso" });
    expect(upgraded(3, { decimalSeparator: "comma" })).toMatchObject({ decimalSeparator: "comma" });
    // That of 4 was already chosen with the new options.
    expect(upgraded(4, { decimalSeparator: "point", dateOrder: "auto" })).toMatchObject({
      decimalSeparator: "point",
      dateOrder: "auto",
    });
  });

  it("una carga antigua que se refresca no empieza a leer 2,500 como 2500: avisa", async () => {
    const options = readStoredResourceOptions(createFilesConnector(), {
      settingsVersion: 3,
      values: { decimalSeparator: "point" },
    });
    const file = 'n;f\n"2,500";26/12/2026\n1.125;27/12/2026\n';
    const read = await readWith(uploadedText("a.csv", file), { options });
    expect(typesOf(read)).toEqual(["text", "text"]);
    expect(read.rows).toEqual([
      ["2,500", "26/12/2026"],
      ["1.125", "27/12/2026"],
    ]);

    for (const [typeOverrides, hint] of [
      [{ n: "integer" }, "choose the decimal mark"],
      [{ f: "date" }, "choose the date order"],
    ] as const) {
      const error = await readWith(uploadedText("a.csv", file), { options, typeOverrides }).catch(
        (e: unknown) => e,
      );
      expect((error as SourceError).sourceMessage).toContain(hint);
      expect((error as SourceError).sourceMessage).not.toContain("2,500");
    }
  });

  it("la prueba de conexión no tiene nada que advertir y dice que no escribe", async () => {
    const report = await createFilesConnector().test({}, createTestContext());
    expect(report.ok).toBe(true);
    expect(report.writeAccess).toBe("not_detected");
  });
});

describe("tipos de las columnas", () => {
  it("infiere cada tipo mirando todos los valores", async () => {
    const text = [
      "activo,cantidad,precio,fecha,instante,reloj,hora,nota,mixta",
      "true,1,10.5,2031-03-04,2031-03-04T08:15:30Z,2031-03-04 10:15,10:15,hola,1",
      "FALSE,-20,0.25,2032-02-29,2031-03-04T08:15:30.5+02:00,2031-03-04T10:15:30.25,23:59:59.5,otra,2.5",
      ",,,,,,,,x",
    ].join("\n");
    const read = await readWith(uploadedText("a.csv", text));
    expect(typesOf(read)).toEqual([
      "boolean",
      "integer",
      "decimal",
      "date",
      "datetime",
      "datetime",
      "time",
      "text",
      "text",
    ]);
    expect(read.rows[0]).toEqual([
      true,
      1,
      "10.5",
      "2031-03-04",
      "2031-03-04T08:15:30Z",
      "2031-03-04T10:15:00",
      "10:15:00",
      "hola",
      "1",
    ]);
    expect(read.rows[1]?.[4]).toBe("2031-03-04T06:15:30.5Z");
    expect(read.rows[2]).toEqual([null, null, null, null, null, null, null, null, "x"]);
  });

  it("un valor al final de un millón de filas cambia el tipo de toda la columna", async () => {
    const lines = ["n"];
    for (let i = 0; i < 30_000; i += 1) lines.push(String(i));
    lines.push("treinta mil");
    const read = await readWith(uploadedText("a.csv", lines.join("\n")));
    expect(typesOf(read)).toEqual(["text"]);
    expect(read.rows).toHaveLength(30_001);
  });

  it("un código con ceros a la izquierda o un entero enorme no pierde nada", async () => {
    const read = await readWith(
      uploadedText("a.csv", "codigo,cuenta\n007,12345678901234567890\n010,1\n"),
    );
    expect(typesOf(read)).toEqual(["text", "decimal"]);
    expect(read.rows[0]).toEqual(["007", "12345678901234567890"]);
  });

  it("una columna con instantes y con horas de reloj queda como texto", async () => {
    const read = await readWith(
      uploadedText("a.csv", "t\n2031-03-04T08:15:30Z\n2031-03-04T08:15:30\n"),
    );
    expect(typesOf(read)).toEqual(["text"]);
  });

  it("una columna sin ningún valor es texto", async () => {
    const read = await readWith(uploadedText("a.csv", "a,b\n1,\n2,\n"));
    expect(typesOf(read)).toEqual(["integer", "text"]);
  });

  it("un tipo elegido gana sobre el inferido, y uno que no corresponde a una columna se ignora", async () => {
    const read = await readWith(uploadedText("a.csv", "n,m\n1,2\n3,4\n"), {
      typeOverrides: { n: "text", otra: "date" },
    });
    expect(typesOf(read)).toEqual(["text", "integer"]);
    expect(read.rows).toEqual([
      ["1", 2],
      ["3", 4],
    ]);
  });

  it("con los tipos y la marca decimal elegidos recorre el archivo una sola vez", async () => {
    let streams = 0;
    const inner = uploadedText("a.csv", "n\n1\n2\n");
    const counted: UploadedContent = {
      ...inner,
      stream() {
        streams += 1;
        return inner.stream();
      },
    };
    const typeOverrides = { n: "integer" } as const;
    await readWith(counted, { options: { decimalSeparator: "point" }, typeOverrides });
    expect(streams).toBe(1);
    await readWith(counted);
    expect(streams).toBe(3);
    // On automatic one has to look at the values to know how the numbers are written.
    await readWith(counted, { typeOverrides });
    expect(streams).toBe(5);
  });

  it("lee números con coma decimal sin tomar un punto por decimal", async () => {
    const options = { delimiter: "semicolon", decimalSeparator: "comma" };
    const read = await readWith(uploadedText("a.csv", "a;b;c\n1,5;1.234;1.5\n-2,25;7;2\n"), {
      options,
    });
    // The point separates thousands; where it does not form groups of three, it is not a number.
    expect(typesOf(read)).toEqual(["decimal", "integer", "text"]);
    expect(read.rows[0]).toEqual(["1.5", 1234, "1.5"]);
    expect(read.rows[1]?.[0]).toBe("-2.25");
  });

  it("en automático, la marca y el orden de las fechas los dicen los valores", async () => {
    const chilean = "monto;unidades;fecha;corta\n1.234.567,5;1.234;26/12/2026;03/04/2026\n";
    const read = await readWith(uploadedText("a.csv", chilean));
    expect(typesOf(read)).toEqual(["decimal", "integer", "date", "date"]);
    expect(read.rows).toEqual([["1234567.5", 1234, "2026-12-26", "2026-04-03"]]);

    const american = 'amount,units,date,short\n"1,234,567.5","1,234",12/26/2026,03/04/2026\n';
    const other = await readWith(uploadedText("b.csv", american));
    expect(typesOf(other)).toEqual(["decimal", "integer", "date", "date"]);
    expect(other.rows).toEqual([["1234567.5", 1234, "2026-12-26", "2026-03-04"]]);
  });

  it("si el archivo no dice la marca o el orden, la columna queda como texto", async () => {
    const read = await readWith(uploadedText("a.csv", "n;f\n1.234;03/04/2026\n"));
    expect(typesOf(read)).toEqual(["text", "text"]);
    expect(read.rows).toEqual([["1.234", "03/04/2026"]]);

    const error = await readWith(uploadedText("a.csv", "n;f\n1.234;03/04/2026\n"), {
      typeOverrides: { n: "integer" },
    }).catch((e: unknown) => e);
    expect((error as SourceError).sourceMessage).toContain("point or the comma");
    expect((error as SourceError).sourceMessage).not.toContain("1.234");
  });

  it("lo elegido manda sobre lo que se podría adivinar", async () => {
    const read = await readWith(uploadedText("a.csv", "n;f\n1.234;03/04/2026\n"), {
      options: { decimalSeparator: "point", dateOrder: "mdy" },
    });
    expect(typesOf(read)).toEqual(["decimal", "date"]);
    expect(read.rows).toEqual([["1.234", "2026-03-04"]]);
  });

  it("un texto elegido como vacío es nulo en cualquier tipo", async () => {
    const read = await readWith(uploadedText("a.csv", "n,t\n1,NA\nNA,algo\n"), {
      options: { nullText: "NA" },
    });
    expect(typesOf(read)).toEqual(["integer", "text"]);
    expect(read.rows).toEqual([
      [1, null],
      [null, "algo"],
    ]);
  });

  it("entre comillas y vacío es un texto vacío en un texto y nulo en un número", async () => {
    const read = await readWith(uploadedText("a.csv", 'n,t\n1,""\n"",\n'), {
      typeOverrides: { n: "integer", t: "text" },
    });
    expect(read.rows).toEqual([
      [1, ""],
      [null, null],
    ]);
  });
});

describe("encabezados", () => {
  it("sin encabezado, las columnas se llaman column_1, column_2", async () => {
    const read = await readWith(uploadedText("a.csv", "1,x\n2,y\n"), {
      options: { header: false },
    });
    expect(read.columns.map((column) => column.name)).toEqual(["column_1", "column_2"]);
    expect(read.rows).toHaveLength(2);
  });

  it("limpia los nombres para que sirvan: vacíos, repetidos, largos y con caracteres de control", async () => {
    const long = "ñ".repeat(60);
    const read = await readWith(
      uploadedText("a.csv", `,ventas,ventas, con\tcontrol ,${long},ventas\n1,2,3,4,5,6\n`),
    );
    const names = read.columns.map((column) => column.name);
    expect(names).toEqual([
      "column_1",
      "ventas",
      "ventas_2",
      "con control",
      "ñ".repeat(31),
      "ventas_3",
    ]);
    for (const name of names) expect(Buffer.byteLength(name)).toBeLessThanOrEqual(63);
    expect(new Set(names).size).toBe(names.length);
  });

  it("con encabezado pero sin filas, entrega las columnas y ninguna fila", async () => {
    const read = await readWith(uploadedText("a.csv", "a,b\n"));
    expect(read.columns.map((column) => column.name)).toEqual(["a", "b"]);
    expect(read.rows).toEqual([]);
  });
});

describe("el texto del archivo", () => {
  it("lee UTF-8 con y sin marca de orden de bytes", async () => {
    const bytes = new TextEncoder().encode("\u{FEFF}nombre\nÍñigo\n");
    const read = await readWith(uploadedBytes("a.csv", bytes));
    expect(read.columns[0]?.name).toBe("nombre");
    expect(read.rows[0]).toEqual(["Íñigo"]);
  });

  it("un archivo que no es UTF-8 falla con un error de configuración que dice qué probar", async () => {
    const bytes = Uint8Array.from([0x6e, 0x0a, 0x4d, 0xe9, 0x78, 0x69, 0x63, 0x6f, 0x0a]);
    const error = await readWith(uploadedBytes("a.csv", bytes)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SourceError);
    expect((error as SourceError).errorClass).toBe("configuration");
    expect((error as SourceError).sourceMessage).toContain("encoding");
    const read = await readWith(uploadedBytes("a.csv", bytes), {
      options: { encoding: "windows-1252" },
    });
    expect(read.rows).toEqual([["México"]]);
  });

  it("lee bien un texto partido en trozos de un byte", async () => {
    const bytes = new TextEncoder().encode("a,b\n東京,🧪\n");
    const read = await readWith(uploadedBytes("a.csv", bytes, { chunk: 1 }));
    expect(read.rows).toEqual([["東京", "🧪"]]);
  });

  it("un archivo vacío falla con un error de configuración", async () => {
    const error = await readWith(uploadedText("a.csv", "")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SourceError);
    expect((error as SourceError).errorClass).toBe("configuration");
  });
});

describe("valores que no caben", () => {
  it("nombran la fila y la columna, no el valor, y el mensaje fijo no los repite", async () => {
    const text = "id,monto\n1,10\n2,secreto-1234\n";
    const error = await readWith(uploadedText("a.csv", text), {
      typeOverrides: { id: "integer", monto: "integer" },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SourceError);
    const failed = error as SourceError;
    expect(failed.errorClass).toBe("configuration");
    expect(failed.sourceMessage).toBe('row 3, column "monto" cannot be read as integer');
    expect(failed.message).not.toContain("monto");
    expect(`${failed.message} ${failed.sourceMessage}`).not.toContain("secreto-1234");
  });

  it("una fecha que no existe en el calendario no pasa en silencio como vacía", async () => {
    const error = await readWith(uploadedText("a.csv", "d\n2031-02-30\n"), {
      typeOverrides: { d: "date" },
    }).catch((e: unknown) => e);
    expect((error as SourceError).sourceMessage).toBe('row 2, column "d" cannot be read as date');
  });

  it("una fila con más valores que el encabezado falla, y una con menos se completa con nulos", async () => {
    const error = await readWith(uploadedText("a.csv", "a,b\n1,2,3\n")).catch((e: unknown) => e);
    expect((error as SourceError).sourceMessage).toContain("row 2 has 3 values");
    const read = await readWith(uploadedText("a.csv", "a,b\n1\n2,3,\n"));
    expect(read.rows).toEqual([
      [1, null],
      [2, 3],
    ]);
  });
});

describe("límites y cancelación", () => {
  it("respeta el tope de filas y el tamaño de los lotes", async () => {
    const lines = ["n"];
    for (let i = 1; i <= 250; i += 1) lines.push(String(i));
    const cursor = await openWith(uploadedText("a.csv", lines.join("\n")), {
      limits: { maxRows: 101, maxBatchRows: 40 },
    });
    const sizes: number[] = [];
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      sizes.push(batch.length);
    }
    await cursor.close();
    expect(sizes).toEqual([40, 40, 21]);
  });

  it("cancelar corta la lectura aunque el archivo siga llegando", async () => {
    const encoder = new TextEncoder();
    const never: UploadedContent = {
      name: "lento.csv",
      size: 1000,
      async *stream() {
        yield encoder.encode("n\n1\n");
        await new Promise(() => undefined);
      },
    };
    // While little is still known of the file (the separator, the header)...
    const controller = new AbortController();
    const opening = openWith(never, {
      typeOverrides: { n: "integer" },
      signal: controller.signal,
    }).catch((e: unknown) => e);
    controller.abort(new Error("cancelado"));
    expect(await opening).toBeInstanceOf(Error);

    // ...and with the rows already arriving.
    const second = new AbortController();
    const cursor = await openWith(never, {
      options: { delimiter: "comma", decimalSeparator: "point" },
      typeOverrides: { n: "integer" },
      signal: second.signal,
      limits: { maxBatchRows: 1 },
    });
    expect(await cursor.next()).toEqual([[1]]);
    const waiting = cursor.next().catch((e: unknown) => e);
    second.abort(new Error("cancelado"));
    expect(await waiting).toBeInstanceOf(Error);
    await cursor.close();
  });

  it("pide un archivo: sin él, o con un recurso de catálogo, es un error de configuración", async () => {
    const session = await createFilesConnector().open({}, createTestContext());
    const call = { signal: new AbortController().signal };
    for (const request of [{}, { resource: ["x"], upload: uploadedText("a.csv", "n\n1\n") }]) {
      const error = await session
        .read({ options: DEFAULT_OPTIONS, limits: LIMITS, ...request }, call)
        .catch((e: unknown) => e);
      expect((error as SourceError).errorClass).toBe("configuration");
    }
    await session.close();
  });
});

describe("un libro de Excel", () => {
  const HEADER = ["id", "cliente", "monto", "pagado", "fecha"];
  const ROWS = [
    [1, "Ana Ruiz", 100.5, true, "2031-03-15"],
    [2, "Beto Gil", 200, false, "2031-03-16"],
    [3, "Carla Peña", 0.25, true, null],
  ] as const;
  const serialOf = (iso: string) =>
    (Date.UTC(...isoParts(iso)) - Date.UTC(1899, 11, 30)) / 86_400_000;
  function isoParts(iso: string): [number, number, number] {
    const [year = 0, month = 1, day = 1] = iso.split("-").map(Number);
    return [year, month - 1, day];
  }
  const ventas = (name = "Ventas") => ({
    name,
    rows: [
      HEADER,
      ...ROWS.map(([id, cliente, monto, pagado, fecha]) => [
        id,
        cliente,
        monto,
        pagado,
        fecha === null ? null : { number: serialOf(fecha), format: "dd/mm/yyyy" },
      ]),
    ],
  });

  it("da la misma tabla que el mismo contenido en CSV", async () => {
    const book = workbookBytes([ventas()]);
    const csv = csvText(
      HEADER,
      ROWS.map((row) => row.map((value) => (typeof value === "boolean" ? String(value) : value))),
    );
    const fromBook = await readWith(uploadedWorkbook("ventas.xlsx", book));
    expect(fromBook).toEqual(await readWith(uploadedText("ventas.csv", csv)));
    expect(typesOf(fromBook)).toEqual(["integer", "text", "decimal", "boolean", "date"]);
  });

  it("lee la hoja que se nombra, y sin nombre la primera visible", async () => {
    const book = workbookBytes([
      { name: "Borrador", rows: [["nada"]], hidden: true },
      ventas("Marzo"),
      { name: "Abril", rows: [["id"], [4]] },
    ]);
    const upload = uploadedWorkbook("ventas.xlsx", book);
    expect((await readWith(upload)).rows).toHaveLength(3);
    expect((await readWith(upload, { options: { sheet: "Abril" } })).rows).toEqual([[4]]);
    const missing = await readWith(upload, { options: { sheet: "Mayo" } }).catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(SourceError);
    expect((missing as SourceError).message).toBe("The workbook has no sheet with that name");
  });

  it("un archivo .xlsx que no es un libro se rechaza al leerlo, con un error de configuración", async () => {
    const error = await readWith(uploadedText("ventas.xlsx", "id,cliente\n1,Ana\n")).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(SourceError);
    expect((error as SourceError).errorClass).toBe("configuration");
    expect((error as SourceError).message).toBe("The file is not an Excel workbook");
  });
});

describe("archivos armados para hacer daño", () => {
  const failureOf = async (run: Promise<unknown>) => {
    try {
      await run;
    } catch (error) {
      return error;
    }
    throw new Error("expected an error");
  };

  it("un encabezado de millones de columnas falla de inmediato, con un error de configuración", async () => {
    const error = await failureOf(
      readWith(uploadedText("a.csv", `${",".repeat(3_000_000)}\n1\n`, { chunk: 1024 * 1024 })),
    );
    expect(error).toBeInstanceOf(SourceError);
    expect((error as SourceError).errorClass).toBe("configuration");
    expect((error as SourceError).sourceMessage).toContain("more than 1000 values");
  });

  it("una fila de datos de millones de valores vacíos falla igual, no se lee entera", async () => {
    const error = await failureOf(
      readWith(uploadedText("a.csv", `a,b\n1,2\n${",".repeat(3_000_000)}\n`)),
    );
    expect((error as SourceError).errorClass).toBe("configuration");
    expect((error as SourceError).sourceMessage).toContain("more than 1000 values");
  });

  it("filas muy largas salen en lotes acotados por tamaño, no solo por número de filas", async () => {
    // 240 rows of 100,000 characters: 24 MB. With a batch of 5,000 rows the whole file would fit.
    const line = `${"x".repeat(49_999)},${"y".repeat(49_999)}\n`;
    const upload = uploadedText("a.csv", `a,b\n${line.repeat(240)}`, { chunk: 4 * 1024 * 1024 });
    const cursor = await openWith(upload, {
      typeOverrides: { a: "text", b: "text" },
      limits: { maxBatchRows: 5000 },
    });
    const sizes: number[] = [];
    let rows = 0;
    try {
      for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
        rows += batch.length;
        sizes.push(
          batch.reduce((sum, row) => sum + String(row[0]).length + String(row[1]).length, 0),
        );
      }
    } finally {
      await cursor.close();
    }
    expect(rows).toBe(240);
    // No batch passes the cap plus one row.
    expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_BATCH_CHARS + 100_000);
    expect(sizes.length).toBeGreaterThanOrEqual(3);
  });

  it("un número que no cabe como decimal queda como texto, y la vista previa no se rompe", async () => {
    const huge = `1${"0".repeat(1200)}`;
    const read = await readWith(
      uploadedText("a.csv", `a,b,c,d\n1e999999999,1e-999999999,${huge},1e3\n2,3,4,5\n`),
    );
    expect(typesOf(read)).toEqual(["text", "text", "text", "decimal"]);
    expect(read.rows[0]).toEqual(["1e999999999", "1e-999999999", huge, "1000"]);
  });
});

describe("el separador de un archivo sin salto de línea al final", () => {
  it("una sola fila separada por tabuladores se lee en tres columnas", async () => {
    for (const chunk of [1, 3, 1024]) {
      const read = await readWith(uploadedText("a.tsv", "a\tb\tc", { chunk }));
      expect(read.columns.map((column) => column.name)).toEqual(["a", "b", "c"]);
      expect(read.rows).toEqual([]);
    }
  });

  it("una sola fila más larga que la muestra de 64 KB también se lee con su separador", async () => {
    // A thousand columns of 73 characters: 73 KB in a row without a line break, more than the
    // sample.
    const names = Array.from(
      { length: 1000 },
      (_, index) => `columna_${String(index).padStart(4, "0")}_${"x".repeat(60)}`,
    );
    const text = names.join("\t");
    expect(text.length).toBeGreaterThan(64 * 1024);
    const read = await readWith(uploadedText("a.tsv", text, { chunk: 16 * 1024 }));
    expect(read.columns).toHaveLength(1000);
    expect(read.columns[0]?.name.startsWith("columna_0000_")).toBe(true);
    expect(read.rows).toEqual([]);
  });

  it("la última fila sin salto también se lee con el separador que el archivo usa", async () => {
    const read = await readWith(uploadedText("a.csv", "a;b\n1;2\n3;4"));
    expect(read.columns.map((column) => column.name)).toEqual(["a", "b"]);
    expect(read.rows).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });
});

describe("lotes acotados por lo que de verdad pesan", () => {
  /** How much a converted row weighs: what its texts take (here everything travels as text). */
  const weight = (row: Row) =>
    row.reduce<number>((sum, value) => sum + String(value ?? "").length, 0);

  /** Goes through the result batch by batch, without keeping the rows: measures and lets go. */
  async function measure(cursor: ResultCursor, sample?: () => void) {
    const batches: { rows: number; chars: number }[] = [];
    let rows = 0;
    try {
      for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
        rows += batch.length;
        batches.push({
          rows: batch.length,
          chars: batch.reduce((sum, row) => sum + weight(row), 0),
        });
        sample?.();
      }
    } finally {
      await cursor.close();
    }
    return { rows, batches };
  }

  const decimals = (columns: number, rows: number, value = "1e999") => {
    const header = Array.from({ length: columns }, (_, index) => `c${index}`).join(",");
    const line = Array.from({ length: columns }, () => value).join(",");
    return `${header}\n${`${line}\n`.repeat(rows)}`;
  };

  it("100 columnas por 2000 filas de 1e999: ningún lote pasa del tope más una fila", async () => {
    // 1.2 MB of file; each converted cell is a thousand digits: 200 million characters.
    const upload = uploadedText("a.csv", decimals(100, 2000), { chunk: 64 * 1024 });
    const cursor = await openWith(upload, { limits: { maxBatchRows: 5000 } });
    expect(cursor.columns.every((column) => column.type === "decimal")).toBe(true);
    const { rows, batches } = await measure(cursor);
    const oneRow = 100 * 1000;
    expect(rows).toBe(2000);
    expect(Math.max(...batches.map((batch) => batch.chars))).toBeLessThanOrEqual(
      MAX_BATCH_CHARS + oneRow,
    );
    // The cap really cuts: it is not a single batch nor one per row.
    expect(batches.length).toBeGreaterThan(20);
    expect(batches.length).toBeLessThan(2000);
  }, 60_000);

  it("el cero con exponente negativo, el peor decimal, también se acota", async () => {
    // `-1e-999` is written with seven characters and stored with a thousand and two.
    const upload = uploadedText("a.csv", decimals(100, 400, "-1e-999"), { chunk: 64 * 1024 });
    const cursor = await openWith(upload, { limits: { maxBatchRows: 5000 } });
    const { rows, batches } = await measure(cursor);
    expect(rows).toBe(400);
    expect(Math.max(...batches.map((batch) => batch.chars))).toBeLessThanOrEqual(
      MAX_BATCH_CHARS + 100 * 1002,
    );
  }, 60_000);

  it("con todos los tipos elegidos, el lote también se corta por lo convertido", async () => {
    const overrides = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [`c${index}`, "decimal" as const]),
    );
    const upload = uploadedText("a.csv", decimals(100, 2000), { chunk: 64 * 1024 });
    const cursor = await openWith(upload, {
      typeOverrides: overrides,
      limits: { maxBatchRows: 5000 },
    });
    const { batches } = await measure(cursor);
    expect(Math.max(...batches.map((batch) => batch.chars))).toBeLessThanOrEqual(
      MAX_BATCH_CHARS + 100 * 1000,
    );
  }, 60_000);

  /** Rows of text values of a million characters, with their header. */
  const millions = (columns: number, rows: number) => {
    const big = "x".repeat(1_000_000);
    const row = `${Array.from({ length: columns }, () => big).join(",")}\n`;
    const header = `${Array.from({ length: columns }, (_, index) => `t${index}`).join(",")}\n`;
    return `${header}${row.repeat(rows)}`;
  };

  it("con las filas más largas que se leen, un lote no pasa de dos veces el tope", async () => {
    // Eight values of a million characters: a row almost at the cap of a batch.
    const cursor = await openWith(uploadedText("a.csv", millions(8, 5)), {
      limits: { maxBatchRows: 5000 },
    });
    const { rows, batches } = await measure(cursor);
    expect(rows).toBe(5);
    expect(batches.map((batch) => batch.rows)).toEqual([2, 2, 1]);
    expect(MAX_ROW_CHARS).toBeLessThanOrEqual(MAX_BATCH_CHARS);
    expect(Math.max(...batches.map((batch) => batch.chars))).toBeLessThanOrEqual(
      MAX_BATCH_CHARS + MAX_ROW_CHARS,
    );
  }, 60_000);

  it("una fila más larga que el tope de una fila no se lee: es un error de configuración", async () => {
    // Nine values of a million: before, it came out in a batch of its own, and with a thousand such
    // values a single row was a billion characters. It fails the same with the types already
    // chosen.
    const text = millions(9, 3);
    const overrides = Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [`t${index}`, "text" as const]),
    );
    for (const typeOverrides of [undefined, overrides]) {
      const failure = await readWith(uploadedText("a.csv", text), {
        ...(typeOverrides ? { typeOverrides } : {}),
        limits: { maxBatchRows: 5000 },
      }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(SourceError);
      expect((failure as SourceError).errorClass).toBe("configuration");
      expect((failure as SourceError).sourceMessage).toContain(
        `a row is longer than ${MAX_ROW_CHARS} characters`,
      );
    }
  }, 60_000);

  it("una fila que pasa del tope solo al convertirse tampoco se lee, y dice cuál es", async () => {
    // Ten lists of `1e20`: 2 million characters in the file and 8.8 million converted.
    const list = `"[${Array.from({ length: 40_000 }, () => "1e20").join(",")}]"`;
    const header = Array.from({ length: 10 }, (_, index) => `j${index}`);
    const small = Array.from({ length: 10 }, () => "[1]").join(",");
    const text = `${header.join(",")}\n${small}\n${Array.from({ length: 10 }, () => list).join(",")}\n`;
    const failure = await readWith(uploadedText("a.csv", text), {
      typeOverrides: Object.fromEntries(header.map((name) => [name, "json" as const])),
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SourceError);
    expect((failure as SourceError).errorClass).toBe("configuration");
    expect((failure as SourceError).sourceMessage).toBe(
      `row 3 is longer than ${MAX_ROW_CHARS} characters once its values are read`,
    );
  }, 60_000);

  it("un lote liviano de filas que ocupan mucho en el archivo también se corta", async () => {
    // A short text and a JSON of a million spaces: the row weighs 22 characters converted and a
    // million in the file. The text is a piece of the chunk read and holds it while it lives: a
    // batch counted only by what is converted would keep the whole file.
    const line = `${"k".repeat(20)},[${" ".repeat(999_976)}]\n`;
    expect(line.length).toBe(1_000_000);
    const cursor = await openWith(uploadedText("a.csv", `t,j\n${line.repeat(30)}`), {
      typeOverrides: { t: "text", j: "json" },
      limits: { maxBatchRows: 5000 },
    });
    const { rows, batches } = await measure(cursor);
    expect(rows).toBe(30);
    // What the rows of a batch take in the file: at most the cap plus one row.
    for (const batch of batches) {
      expect(batch.rows * line.length).toBeLessThanOrEqual(MAX_BATCH_CHARS + line.length);
    }
    expect(batches.map((batch) => batch.rows)).toEqual([9, 9, 9, 3]);
  }, 60_000);

  it("con 1000 columnas por 2000 filas de 1e999 la memoria no pasa de unos cientos de MB", async () => {
    // Without the fix, the load batch (5000 rows) gathers 2000 rows of a million characters: 2 GB.
    const upload = uploadedText("a.csv", decimals(1000, 2000), { chunk: 1024 * 1024 });
    const baseline = process.memoryUsage().heapUsed;
    let peak = baseline;
    const cursor = await openWith(upload, { limits: { maxBatchRows: 5000 } });
    const { rows } = await measure(cursor, () => {
      peak = Math.max(peak, process.memoryUsage().heapUsed);
    });
    expect(rows).toBe(2000);
    const growthMb = (peak - baseline) / (1024 * 1024);
    // A batch is at most 8 Mi characters (some 8 MB of text): the bound leaves much margin for what
    // the collector has not yet freed, and stays far from the gigabyte a batch without a cap would
    // give.
    expect(growthMb).toBeLessThan(300);
  }, 120_000);
});

describe("rapidez", () => {
  it("lee doscientas mil filas de cinco columnas en pocos segundos", async () => {
    const lines = ["id,nombre,region,monto,fecha"];
    for (let i = 0; i < 200_000; i += 1) {
      lines.push(
        `${i},cliente ${i % 5000},zona ${i % 12},${(i % 977) / 4},2031-0${1 + (i % 9)}-1${i % 9}`,
      );
    }
    const started = performance.now();
    const read = await readWith(uploadedText("a.csv", lines.join("\n")));
    const seconds = (performance.now() - started) / 1000;
    expect(read.rows).toHaveLength(200_000);
    expect(typesOf(read)).toEqual(["integer", "text", "text", "decimal", "date"]);
    expect(seconds).toBeLessThan(20);
  }, 60_000);
});

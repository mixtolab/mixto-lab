/**
 * Reading a JSON as a table (ADR 0221): which shapes are read, how it is flattened, which type each
 * column gets and what a file that does not serve says. All the data is made up.
 */
import {
  type ColumnInfo,
  type CommonType,
  type ExecutionLimits,
  type Row,
  SourceError,
  type UploadedContent,
} from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import { fileOptionsOf } from "./file-options";
import { jsonRecords, readFile } from "./file-reader";
import { MAX_ROW_VALUES } from "./json";
import { uploadedBytes, uploadedText } from "./testing/csv-text";

const LIMITS: ExecutionLimits = { maxRows: 1_000_000, maxBatchRows: 1000, timeoutMs: 60_000 };

interface Extra {
  options?: Record<string, string | number | boolean>;
  typeOverrides?: Record<string, CommonType>;
  limits?: Partial<ExecutionLimits>;
  lines?: boolean;
  chunk?: number;
}

async function read(
  content: string | UploadedContent,
  extra: Extra = {},
): Promise<{ columns: ColumnInfo[]; rows: Row[] }> {
  const upload =
    typeof content === "string"
      ? uploadedText("datos.json", content, extra.chunk === undefined ? {} : { chunk: extra.chunk })
      : content;
  const cursor = await readFile({
    upload,
    kind: extra.lines ? "jsonl" : "json",
    options: fileOptionsOf(extra.options ?? {}),
    typeOverrides: extra.typeOverrides ?? {},
    limits: { ...LIMITS, ...extra.limits },
    signal: new AbortController().signal,
    onClose: () => {},
  });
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

async function failure(content: string, extra: Extra = {}): Promise<string> {
  const error = await read(content, extra).then(
    () => null,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(SourceError);
  const source = error as SourceError;
  expect(source.errorClass).toBe("configuration");
  return source.sourceMessage ?? "";
}

const typesOf = (columns: readonly ColumnInfo[]) =>
  Object.fromEntries(columns.map((column) => [column.name, column.type]));

describe("las formas que se leen", () => {
  const rows = '[{"region":"norte","total":10},{"region":"sur","total":20}]';
  const table = {
    columns: [
      { name: "region", type: "text" },
      { name: "total", type: "integer" },
    ],
    rows: [
      ["norte", 10],
      ["sur", 20],
    ],
  };

  it("una lista de objetos", async () => {
    expect(await read(rows)).toEqual(table);
  });

  it("la lista dentro de un objeto, a cualquier hondura, con lo demás alrededor", async () => {
    expect(
      await read(`{"total":2,"datos":${rows}}`, { options: { recordsPath: "datos" } }),
    ).toEqual(table);
    const deep = `{"meta":{"datos":[1,[2]]},"a":{"b":${rows},"c":"x"},"fin":null}`;
    expect(await read(deep, { options: { recordsPath: "a.b" } })).toEqual(table);
    // A position inside a list, as in the API connector.
    expect(await read(`[{"x":1},${rows}]`, { options: { recordsPath: "1" } })).toEqual(table);
  });

  it("un objeto por línea (JSON Lines), con líneas en blanco y cualquier salto de línea", async () => {
    const lines = '{"region":"norte","total":10}\r\n\r\n{"region":"sur","total":20}\r\n';
    expect(await read(lines, { lines: true })).toEqual(table);
    expect(await read(lines.replaceAll("\r\n", "\r"), { lines: true, chunk: 1 })).toEqual(table);
    expect(await read(lines.replaceAll("\r\n", "\n").trimEnd(), { lines: true })).toEqual(table);
  });

  it("con la marca de orden de bytes y en la codificación que se elija", async () => {
    expect(await read(`\ufeff${rows}`)).toEqual(table);
    // "año" in windows-1252: the eñe is a single byte.
    const latin = uploadedBytes(
      "datos.json",
      Uint8Array.from(
        [...'[{"n":"a'].map((c) => c.charCodeAt(0)).concat(0xf1, 0x6f, 0x22, 0x7d, 0x5d),
      ),
    );
    expect((await read(latin, { options: { encoding: "windows-1252" } })).rows).toEqual([["año"]]);
    await expect(read(latin)).rejects.toMatchObject({ errorClass: "configuration" });
  });

  it("da lo mismo cómo lleguen partidos los trozos", async () => {
    const text =
      '{"meta":"\\u00e1","filas":[\r\n {"a":"x\\n\\"y\\"","b":-12.5e2,"c":{"d":true,"e":null}},\n {"a":"\\ud83d\\ude00 ñ","b":3,"c":{"d":false,"e":[1,{"f":"g"}]}}]}';
    const whole = await read(text, { options: { recordsPath: "filas" } });
    expect(whole.rows).toHaveLength(2);
    for (let chunk = 1; chunk <= 24; chunk += 1) {
      expect(await read(text, { options: { recordsPath: "filas" }, chunk })).toEqual(whole);
    }
  });

  it("muchas filas, en lotes, y se detiene en el tope pedido", async () => {
    const many = Array.from({ length: 5000 }, (_, id) => ({ id, nombre: `fila ${id}` }));
    const all = await read(JSON.stringify(many));
    expect(all.rows).toHaveLength(5000);
    expect(all.rows.at(-1)).toEqual([4999, "fila 4999"]);
    expect((await read(JSON.stringify(many), { limits: { maxRows: 3 } })).rows).toHaveLength(3);
  });
});

describe("columnas y aplanado", () => {
  it("abre los objetos anidados y deja las listas enteras en una columna JSON", async () => {
    const { columns, rows } = await read(
      '[{"id":1,"cliente":{"nombre":"Ana","dir":{"ciudad":"Ejemplo"}},"etiquetas":["a","b"]}]',
    );
    expect(columns).toEqual([
      { name: "id", type: "integer" },
      { name: "cliente.nombre", type: "text" },
      { name: "cliente.dir.ciudad", type: "text" },
      { name: "etiquetas", type: "json" },
    ]);
    expect(rows).toEqual([[1, "Ana", "Ejemplo", ["a", "b"]]]);
  });

  it("aplana solo hasta los niveles que se digan: más abajo queda como JSON", async () => {
    const text = '[{"a":{"b":{"c":{"d":{"e":1}}}}}]';
    expect((await read(text)).columns).toEqual([{ name: "a.b.c.d", type: "json" }]);
    expect((await read(text, { options: { flattenDepth: 1 } })).columns).toEqual([
      { name: "a.b", type: "json" },
    ]);
    expect((await read(text, { options: { flattenDepth: 0 } })).columns).toEqual([
      { name: "a", type: "json" },
    ]);
  });

  it("las columnas salen de todas las filas, y la que falta queda vacía", async () => {
    const { columns, rows } = await read('[{"a":1},{"b":"x"},{"a":2,"c":{"d":true}}]');
    expect(columns.map((column) => column.name)).toEqual(["a", "b", "c.d"]);
    expect(rows).toEqual([
      [1, null, null],
      [null, "x", null],
      [2, null, true],
    ]);
  });

  it("un objeto que a veces viene nulo o vacío no suma una columna aparte", async () => {
    const { columns, rows } = await read('[{"a":null},{"a":{"b":1}},{"a":{}},{"a":[]}]');
    expect(columns).toEqual([{ name: "a.b", type: "integer" }]);
    expect(rows).toEqual([[null], [1], [null], [null]]);
  });

  it("un campo que a veces es objeto y a veces un valor queda en las dos columnas", async () => {
    const { columns, rows } = await read('[{"a":5},{"a":{"b":1}}]');
    expect(columns.map((column) => column.name)).toEqual(["a", "a.b"]);
    expect(rows).toEqual([
      [5, null],
      [null, 1],
    ]);
  });

  it("dos caminos que dan el mismo nombre no se pisan", async () => {
    const { columns, rows } = await read('[{"a.b":1,"a":{"b":2}}]');
    expect(columns.map((column) => column.name)).toEqual(["a.b", "a.b_2"]);
    expect(rows).toEqual([[1, 2]]);
  });

  it("__proto__ y constructor son nombres como cualquier otro", async () => {
    const { columns, rows } = await read('[{"__proto__":1,"constructor":{"prototype":"x"}}]');
    expect(columns.map((column) => column.name)).toEqual(["__proto__", "constructor.prototype"]);
    expect(rows).toEqual([[1, "x"]]);
  });
});

describe("tipos", () => {
  it("respeta lo que dice el JSON: un texto que parece número o booleano sigue siendo texto", async () => {
    const { columns, rows } = await read(
      '[{"codigo":"007","cantidad":"10","sirve":"true","n":10,"b":true}]',
    );
    expect(typesOf(columns)).toEqual({
      codigo: "text",
      cantidad: "text",
      sirve: "text",
      n: "integer",
      b: "boolean",
    });
    expect(rows).toEqual([["007", "10", "true", 10, true]]);
  });

  it("los decimales escritos entre comillas son decimales, con sus cifras", async () => {
    const { columns, rows } = await read(
      '[{"importe":"125.90","codigo":"10","mixto":"1.5","serie":"1.5e3"},{"importe":"-0.00","codigo":"20","mixto":"2","serie":"2.0e1"}]',
    );
    expect(typesOf(columns)).toEqual({
      importe: "decimal",
      codigo: "text",
      mixto: "text",
      serie: "text",
    });
    expect(rows[0]).toEqual(["125.90", "10", "1.5", "1.5e3"]);
  });

  it("con coma elegida, los textos con coma son decimales y los números de JSON se leen igual", async () => {
    const content = JSON.stringify([
      { entre_comillas: "12,50", numero: 3.5, entero: 4, con_punto: "1.234", mixto: 2.5 },
      { entre_comillas: "-0,5", numero: 1e2, entero: 5, con_punto: "9.000", mixto: "7,25" },
    ]);
    const { columns, rows } = await read(content, { options: { decimalSeparator: "comma" } });
    expect(columns.map((column) => column.type)).toEqual([
      "decimal",
      "decimal",
      "integer",
      "text",
      "text",
    ]);
    expect(rows).toEqual([
      ["12.50", "3.5", 4, "1.234", "2.5"],
      ["-0.5", "100", 5, "9.000", "7,25"],
    ]);
    // If the person says the mixture is decimal, each value is read as it was written.
    const chosen = await read(content, {
      options: { decimalSeparator: "comma" },
      typeOverrides: { mixto: "decimal", entero: "float" },
    });
    expect(chosen.rows.map((row) => [row[2], row[4]])).toEqual([
      [4, "2.5"],
      [5, "7.25"],
    ]);
  });

  it("en automático, la marca y el orden salen de los textos de todo el archivo", async () => {
    const content = JSON.stringify([
      { monto: "1.234,50", corto: "1.234", dia: "26/12/2026", corta: "03/04/2026", n: 3.5 },
    ]);
    const { columns, rows } = await read(content);
    expect(typesOf(columns)).toEqual({
      monto: "decimal",
      // Quoted digits without decimals: still text, like a code.
      corto: "text",
      dia: "date",
      corta: "date",
      n: "decimal",
    });
    expect(rows).toEqual([["1234.50", "1.234", "2026-12-26", "2026-04-03", "3.5"]]);
    const chosen = await read(content, { typeOverrides: { corto: "integer" } });
    expect(chosen.rows[0]?.[1]).toBe(1234);
  });

  it("los textos con forma de fecha son fechas, y el texto vacío no decide el tipo", async () => {
    const { columns, rows } = await read(
      '[{"dia":"2031-03-04","momento":"2031-03-04T08:15:30Z","hora":"10:15"},{"dia":"","momento":null,"hora":"23:00"}]',
    );
    expect(typesOf(columns)).toEqual({ dia: "date", momento: "datetime", hora: "time" });
    expect(rows[1]).toEqual([null, null, "23:00:00"]);
  });

  it("no redondea ningún número", async () => {
    const { columns, rows } = await read(
      '[{"id":12345678901234567890,"precio":0.1000000000000000000001,"n":1},{"id":2,"precio":1e3,"n":2.5}]',
    );
    expect(typesOf(columns)).toEqual({ id: "decimal", precio: "decimal", n: "decimal" });
    expect(rows).toEqual([
      ["12345678901234567890", "0.1000000000000000000001", "1"],
      ["2", "1000", "2.5"],
    ]);
  });

  it("una lista con un número que JSON no guarda exacto queda como texto, con sus cifras", async () => {
    const { columns, rows } = await read('[{"ids":[12345678901234567890, 2]}]');
    expect(columns).toEqual([{ name: "ids", type: "text" }]);
    expect(rows).toEqual([["[12345678901234567890,2]"]]);
    expect(
      await failure('[{"ids":[12345678901234567890]}]', { typeOverrides: { ids: "json" } }),
    ).toBe('column "ids" has a number with more digits than JSON keeps: read it as text');
    // Those that do fit exact, even if written long, are JSON.
    expect((await read('[{"x":[1.50000000000000000000, 1e2]}]')).columns[0]?.type).toBe("json");
  });

  it("si una columna mezcla clases es texto; si trae listas u objetos, JSON", async () => {
    const { columns, rows } = await read(
      '[{"m":1,"j":[1]},{"m":"dos","j":"tres"},{"m":true,"j":4}]',
    );
    expect(typesOf(columns)).toEqual({ m: "text", j: "json" });
    expect(rows).toEqual([
      ["1", [1]],
      ["dos", "tres"],
      ["true", 4],
    ]);
  });

  it("el texto que significa vacío se aplica a los textos, no a los números", async () => {
    const { columns, rows } = await read('[{"a":"0","b":0},{"a":"x","b":1}]', {
      options: { nullText: "0" },
    });
    expect(typesOf(columns)).toEqual({ a: "text", b: "integer" });
    expect(rows).toEqual([
      [null, 0],
      ["x", 1],
    ]);
  });

  it("la persona puede cambiar el tipo de una columna", async () => {
    const { rows } = await read('[{"monto":"12.50","n":7,"t":{"u":"v"}}]', {
      typeOverrides: { monto: "decimal", n: "text", "t.u": "json" },
    });
    expect(rows).toEqual([["12.50", "7", "v"]]);
    expect(await failure('[{"a":1},{"a":"x"}]', { typeOverrides: { a: "integer" } })).toBe(
      'row 2, column "a" cannot be read as integer',
    );
  });
});

describe("un archivo que no sirve dice dónde", () => {
  it.each([
    ['[{"a":1},\n {"a":2,}]', 'line 2, column 9: a value is missing before "}"'],
    ['[{"a":1}\n{"a":2}]', 'line 2, column 1: expected "," or the end of the object or list'],
    ['[{"a" 1}]', 'line 1, column 7: expected ":"'],
    [
      "[{a:1}]",
      "line 1, column 3: expected a value: text goes in quotes, and NaN and Infinity are not JSON",
    ],
    [
      '[{"a":NaN}]',
      "line 1, column 7: expected a value: text goes in quotes, and NaN and Infinity are not JSON",
    ],
    ['[{"a":01}]', "line 1, column 7: a number is not written as JSON writes numbers"],
    [
      '[{"a":"x\ny"}]',
      "line 1, column 9: a text value has a line break or control character in it",
    ],
    ['[{"a":"\\q"}]', "line 1, column 9: invalid escape in text"],
    ['[{"a":1}', "line 1, column 9: the file ends before the JSON is complete"],
    ['[{"a":"x', "line 1, column 9: the file ends inside a text value"],
    ["", "line 1, column 1: the file is empty"],
    ['[{"a":1}]]', 'line 1, column 10: unexpected "]"'],
    ['[{"a":1,"a":2}]', "line 1, column 9: a property is repeated in the same row"],
    [
      '[{"a":"\\ud800"}]',
      "line 1, column 7: a text value has half of a character pair (\\ud800 to \\udfff alone)",
    ],
    ['[{"a":1},2]', "line 1, column 10: each row must be an object"],
    ["[[1,2]]", "line 1, column 2: each row must be an object"],
    ['"hola"', "line 1, column 1: the file must hold a list of objects or an object"],
    ["[]", "the file has no rows"],
    ["[{}]", "the rows of the file have no properties"],
  ])("%j", async (text, message) => {
    expect(await failure(text)).toBe(message);
  });

  it("también cuando la falla está fuera de las filas", async () => {
    expect(await failure('{"d":[{"a":1}],"x":[1,]}', { options: { recordsPath: "d" } })).toBe(
      'line 1, column 23: a value is missing before "]"',
    );
  });

  it("un objeto sin decir dónde están las filas propone las listas que tiene", async () => {
    expect(await failure('{"total":2,"datos":[{"a":1}],"errores":[]}')).toBe(
      'the file is an object, not a list of rows: write in "where the rows are" the property that holds them, such as "datos" or "errores"',
    );
    expect(await failure('{"a":1}')).toBe(
      "the file is an object, not a list of rows: it has no list inside",
    );
  });

  it("un camino que no lleva a una lista", async () => {
    const path = (recordsPath: string) => ({ options: { recordsPath } });
    expect(await failure('{"a":[]}', path("b"))).toBe('there is no list at "b"');
    expect(await failure('{"a":{}}', path("a"))).toBe(
      'line 1, column 6: "a" is an object, not a list',
    );
    expect(await failure('{"a":3}', path("a"))).toBe('line 1, column 6: there is no list at "a"');
    expect(await failure('{"a":null}', path("a"))).toBe("the file has no rows");
    expect(await failure('{"a":[],"a":[]}', path("a"))).toBe(
      "line 1, column 13: a property on the way to the rows is repeated",
    );
    expect(await failure("{}", path("a..b"))).toBe(
      '"a..b" has an empty part: write the properties separated by one dot',
    );
  });

  it("varios objetos seguidos en un .json sugieren JSON Lines", async () => {
    expect(await failure('{"a":1}\n{"a":2}\n')).toBe(
      "line 2, column 1: there is more text after the end of the JSON value (a file with one object per line is JSON Lines, .jsonl)",
    );
  });

  it("en JSON Lines, una fila por línea", async () => {
    const lines = { lines: true };
    expect(await failure('{"a":1} {"a":2}', lines)).toBe(
      "line 1, column 9: each line holds only one value",
    );
    expect(await failure('{"a":1}\n{"a":\n2}', lines)).toBe(
      "line 3, column 1: a row must be written on a single line",
    );
    expect(await failure('[{"a":1}]', lines)).toBe("line 1, column 1: each line must be an object");
    expect(await failure('{"a":1}\n{"a":', lines)).toBe(
      "line 2, column 6: the file ends before the JSON is complete",
    );
    expect(await failure("\n\n", lines)).toBe("the file has no rows");
  });

  it("con topes: hondura, columnas y largo de un valor", async () => {
    const deep = `[{"a":${"[".repeat(200)}${"]".repeat(200)}}]`;
    expect(await failure(deep)).toContain("more than 100 levels of nesting");
    const wide = `[${JSON.stringify(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`c${i}`, 1])))}]`;
    expect(await failure(wide)).toContain("more than 1000 columns");
    const long = `[{"a":"${"x".repeat(1_000_001)}"}]`;
    expect(await failure(long)).toContain("a value is longer than");
    // Outside the rows nothing is kept, so a huge value there does not bother.
    const skipped = `{"blob":"${"x".repeat(1_000_001)}","d":[{"a":1}]}`;
    expect((await read(skipped, { options: { recordsPath: "d" } })).rows).toEqual([[1]]);
  });
});

describe("archivos hechos para dañar", () => {
  // Half a million zeros followed by another digit: with a time that grows with the square of the
  // length that is minutes without serving anyone, and the test passes its deadline. With one that
  // grows with the length, nothing.
  it("un número con muchísimos ceros se lee sin trabar el proceso, con sus cifras", async () => {
    const number = `0.1${"0".repeat(500_000)}1`;
    const { columns, rows } = await read(`[{"a":[${number}]}]`);
    expect(typesOf(columns)).toEqual({ a: "text" });
    expect(rows[0]?.[0]).toBe(`[${number}]`);
  });

  it("una fila con demasiados valores falla: el tope de texto no acota la memoria", async () => {
    const list = (values: number) => `[{"a":[${"{},".repeat(values - 1)}{}]}]`;
    // The list and its elements are `MAX_ROW_VALUES` values: exactly at the cap it is read.
    expect((await read(list(MAX_ROW_VALUES - 1))).rows).toHaveLength(1);
    expect(await failure(list(MAX_ROW_VALUES))).toContain(`more than ${MAX_ROW_VALUES} values`);
    expect(await failure(`{"a":[${"0,".repeat(MAX_ROW_VALUES)}0]}`, { lines: true })).toContain(
      "values",
    );
  });

  it("los lotes se cortan también por cantidad de valores, los leídos y los entregados", async () => {
    // 40 rows of 20,000 values: by rows (2000) and by text (8 MiB) they would all go together.
    const row = `{"a":[${"1,".repeat(19_998)}1]}`;
    const text = Array.from({ length: 40 }, () => row).join("\n");
    const upload = uploadedText("datos.jsonl", text, { chunk: 16_000 });
    const signal = new AbortController().signal;
    const sizes: number[] = [];
    for await (const batch of jsonRecords(upload, fileOptionsOf({}), true, signal)) {
      sizes.push(batch.reduce((total, record) => total + record.size, 0));
    }
    expect(Math.max(...sizes)).toBeLessThan(MAX_ROW_VALUES * 1.5);

    const cursor = await readFile({
      upload,
      kind: "jsonl",
      options: fileOptionsOf({}),
      typeOverrides: {},
      limits: LIMITS,
      signal,
      onClose: () => {},
    });
    const rows: number[] = [];
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      rows.push(batch.length);
    }
    await cursor.close();
    expect(rows.reduce((total, count) => total + count, 0)).toBe(40);
    expect(Math.max(...rows)).toBeLessThanOrEqual(MAX_ROW_VALUES / 20_000);
  });
});

/** A signal given once, and the wait for that signal. */
function signalled(): { given: Promise<void>; give: () => void } {
  let give = (): void => {};
  const given = new Promise<void>((resolve) => {
    give = resolve;
  });
  return { given, give };
}

describe("cancelar", () => {
  it("corta la lectura que está esperando y suelta el archivo", async () => {
    // Without deadlines: the file warns that it is already waiting, and goes on only when the test
    // lets it.
    const waiting = signalled();
    const rest = signalled();
    const released = signalled();
    const controller = new AbortController();
    const upload: UploadedContent = {
      name: "lento.json",
      size: 10,
      async *stream() {
        try {
          yield new TextEncoder().encode("[");
          waiting.give();
          await rest.given;
          yield new TextEncoder().encode("]");
        } finally {
          released.give();
        }
      },
    };
    const reading = readFile({
      upload,
      kind: "json",
      options: fileOptionsOf({}),
      typeOverrides: {},
      limits: LIMITS,
      signal: controller.signal,
      onClose: () => {},
    });
    const outcome = expect(reading).rejects.toThrow("cancelado");
    await waiting.given;
    controller.abort(new Error("cancelado"));
    await outcome;
    rest.give();
    await expect(released.given).resolves.toBeUndefined();
  });
});

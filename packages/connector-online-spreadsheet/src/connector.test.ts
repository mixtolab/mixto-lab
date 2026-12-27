/**
 * Lo propio del conector de planilla en línea, más allá de la suite de conformidad: cómo se leen
 * y se tipan las hojas (encabezados, filas desparejas, fechas, celdas vacías), que el permiso que
 * pide es solo el de lectura y nunca escribe, cada falla del proveedor con su clase de error, y que
 * ni la llave ni lo que se deriva de ella salen en un mensaje. Todo contra el proveedor simulado,
 * con datos inventados, por la puerta a la red de verdad.
 */
import {
  type AnyConnector,
  type CommonType,
  type ConnectorContext,
  type ConnectorNetwork,
  type ConnectorSession,
  type ExecutionLimits,
  type FieldValues,
  type ResultCursor,
  type Row,
  readStoredConfig,
  SourceError,
  sourceErrorClass,
  type TestReport,
  toSourceErrorData,
} from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { createTestContext } from "@mixto/connectors/testing";
import { MAX_BATCH_CHARS } from "@mixto/source-kit/limits";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOnlineSpreadsheetConnector } from "./connector";
import {
  WRITE_CHECK_MAX_FILES,
  WRITE_CHECK_MAX_SECONDS,
  WRITE_CHECK_SECONDS_CEILING,
} from "./manifest";
import { providerOf } from "./providers";
import { ACCESS_SCOPE, FILES_SCOPE, googleSheets } from "./providers/google-sheets";
import { MAX_COLUMNS } from "./reader";
import {
  type Intercepted,
  SIM_FILES_READ_ONLY_SCOPE,
  SIM_READ_ONLY_SCOPE,
  type SimCell,
  type SimulatedSheets,
  sheetsConfig,
  startSimulatedSheets,
} from "./testing";

const WIDE: ExecutionLimits = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 60_000 };
const connector: AnyConnector = createOnlineSpreadsheetConnector();

const services: SimulatedSheets[] = [];
const sessions: ConnectorSession[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close().catch(() => undefined)));
  await Promise.all(services.splice(0).map((service) => service.close()));
});

/** Un proveedor simulado, la puerta a la red de verdad y todo lo que hace falta para usarlos. */
async function rig() {
  const service = await startSimulatedSheets();
  services.push(service);
  const network = createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY, timeoutMs: 5_000 });
  const logs = createTestContext();
  const context: ConnectorContext = { signal: logs.signal, network, log: logs.log };
  const config = (changes: Record<string, string | boolean | number> = {}): FieldValues => ({
    ...sheetsConfig(service, service.accounts.reader),
    ...changes,
  });
  const open = async (changes?: Record<string, string | boolean | number>) => {
    const session = await connector.open(config(changes), context);
    sessions.push(session);
    return session;
  };
  /** Una planilla nueva, compartida con la cuenta lectora, con una hoja `Datos`. */
  const sheet = (rows: SimCell[][], name = "Datos") => {
    const created = service.addSpreadsheet([{ name, rows }], [service.accounts.reader]);
    return { id: created.id, name, created };
  };
  const opts = (target: { id: string; name: string }, more: FieldValues = {}): FieldValues => ({
    spreadsheet: target.id,
    sheet: target.name,
    ...more,
  });
  return { service, network, context, logs, config, open, sheet, opts };
}

async function start(
  session: ConnectorSession,
  options: FieldValues,
  extra: {
    limits?: Partial<ExecutionLimits>;
    typeOverrides?: Readonly<Record<string, CommonType>>;
    signal?: AbortSignal;
  } = {},
): Promise<ResultCursor> {
  const read = session.read;
  if (!read) throw new Error("the session has no read method");
  return read.call(
    session,
    {
      options,
      limits: { ...WIDE, ...extra.limits },
      ...(extra.typeOverrides ? { typeOverrides: extra.typeOverrides } : {}),
    },
    { signal: extra.signal ?? new AbortController().signal },
  );
}

async function readAll(
  session: ConnectorSession,
  options: FieldValues,
  extra: Parameters<typeof start>[2] = {},
): Promise<{ columns: ResultCursor["columns"]; rows: Row[]; batches: number[] }> {
  const cursor = await start(session, options, extra);
  const rows: Row[] = [];
  const batches: number[] = [];
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      batches.push(batch.length);
      rows.push(...batch);
    }
  } finally {
    await cursor.close();
  }
  return { columns: cursor.columns, rows, batches };
}

async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return expect.unreachable("it should have failed");
}

const columnsOf = (result: { columns: ResultCursor["columns"] }) =>
  result.columns.map((column) => `${column.name}:${column.type}`);

// ── Encabezados, tipos y filas desparejas ──────────────────────────────────────────────

describe("una hoja como tabla", () => {
  it("la primera fila da los nombres y los tipos se infieren como en una tabla de texto", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["id", "cliente", "monto", "pagado", "fecha", "visto", "codigo"],
      [1, "Ana Ruiz", 10.5, true, { date: "2031-03-04" }, "2031-03-04T08:15:30Z", "007"],
      [2, "Beto Gil", 20, false, { date: "2031-03-05" }, "2031-03-05T09:00:00Z", "012"],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(columnsOf(result)).toEqual([
      "id:integer",
      "cliente:text",
      "monto:decimal",
      "pagado:boolean",
      "fecha:date",
      "visto:datetime",
      // Un código con ceros a la izquierda es texto, no un entero.
      "codigo:text",
    ]);
    expect(result.rows).toEqual([
      [1, "Ana Ruiz", "10.5", true, "2031-03-04", "2031-03-04T08:15:30Z", "007"],
      [2, "Beto Gil", "20", false, "2031-03-05", "2031-03-05T09:00:00Z", "012"],
    ]);
  });

  it("sin encabezados, las columnas se llaman column_1, column_2…, y la primera fila es un dato", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["a", 1],
      ["b", 2],
    ]);
    const result = await readAll(await open(), opts(hoja, { header: false }));
    expect(columnsOf(result)).toEqual(["column_1:text", "column_2:integer"]);
    expect(result.rows).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
  });

  it("encabezados vacíos y repetidos reciben un nombre propio", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["total", "total", null, "total"],
      [1, 2, 3, 4],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns.map((column) => column.name)).toEqual([
      "total",
      "total_2",
      "column_3",
      "total_3",
    ]);
  });

  it("el proveedor omite lo vacío del final: las filas más cortas o más largas que la primera completan con nulos", async () => {
    const { open, sheet, opts, service } = await rig();
    const hoja = sheet([["id", "nota"], [1, "uno", "sobra"], [2], [3, null, "más"], [4, "cuatro"]]);
    const result = await readAll(await open(), opts(hoja));
    // El ancho es el de la fila más ancha: la tercera columna no trae encabezado.
    expect(result.columns.map((column) => column.name)).toEqual(["id", "nota", "column_3"]);
    expect(result.rows).toEqual([
      [1, "uno", "sobra"],
      [2, null, null],
      [3, null, "más"],
      [4, "cuatro", null],
    ]);
    // La respuesta del proveedor trajo las filas cortas, tal como lo hace el de verdad.
    expect(service.stats.reads).toBe(1);
  });

  it("una celda vacía es nula en todo tipo, también en texto", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["texto", "numero"],
      ["uno", 1],
      [null, null],
      ["tres", 3],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.rows).toEqual([
      ["uno", 1],
      [null, null],
      ["tres", 3],
    ]);
  });

  it("una fila vacía en el medio queda como fila de nulos: nada se omite en silencio", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([["id"], [1], [null], [3]]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.rows).toEqual([[1], [null], [3]]);
  });

  it("solo el encabezado da una tabla sin filas, con columnas de texto", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([["id", "nombre"]]);
    const result = await readAll(await open(), opts(hoja));
    expect(columnsOf(result)).toEqual(["id:text", "nombre:text"]);
    expect(result.rows).toEqual([]);
  });

  it("un rango sin nada es un error de configuración, no una tabla vacía", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([["id"], [1]]);
    const session = await open();
    const failure = await rejection(() => readAll(session, opts(hoja, { range: "D1:E5" })));
    expect(sourceErrorClass(failure)).toBe("configuration");
  });

  it("el rango recorta la hoja: sus filas, sus columnas y su encabezado", async () => {
    const { open, sheet, opts, service } = await rig();
    const hoja = sheet([
      ["x", "y", "z"],
      ["Ana", "Región", "Monto"],
      ["Beto", "norte", 5],
      ["Carla", "sur", 7],
    ]);
    const result = await readAll(await open(), opts(hoja, { range: "B2:C4" }));
    expect(columnsOf(result)).toEqual(["Región:text", "Monto:integer"]);
    expect(result.rows).toEqual([
      ["norte", 5],
      ["sur", 7],
    ]);
    const values = service.log.filter((request) => request.target.includes("/values/"));
    expect(values.at(-1)?.target).toContain(encodeURIComponent("'Datos'!B2:C4"));
  });

  it("un nombre de hoja con comilla simple se escribe doblada, y una dirección vale como identificador", async () => {
    const { open, sheet, service } = await rig();
    const hoja = sheet([["id"], [1]], "Hoja de O'Brien");
    const address = `https://docs.google.com/spreadsheets/d/${hoja.id}/edit#gid=0`;
    const result = await readAll(await open(), {
      spreadsheet: address,
      sheet: hoja.name,
    });
    expect(result.rows).toEqual([[1]]);
    const values = service.log.filter((request) => request.target.includes("/values/"));
    expect(values.at(-1)?.target).toContain(encodeURIComponent("'Hoja de O''Brien'"));
  });

  it("los tipos que la persona corrige valen, con la misma regla de la tabla de texto", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["id", "bytes", "doc"],
      [1, "AQID", '{"canal":"web"}'],
    ]);
    const session = await open();
    const result = await readAll(session, opts(hoja), {
      typeOverrides: { id: "text", bytes: "binary", doc: "json" },
    });
    expect(columnsOf(result)).toEqual(["id:text", "bytes:binary", "doc:json"]);
    expect(result.rows).toEqual([["1", "AQID", { canal: "web" }]]);
    // Un valor que no cabe en el tipo elegido falla, y nombra la fila y la columna, no el valor.
    const bad = sheet([["monto"], [1], ["no es un número"]]);
    const failure = await rejection(() =>
      readAll(session, opts(bad), { typeOverrides: { monto: "integer" } }),
    );
    expect(sourceErrorClass(failure)).toBe("configuration");
    const data = toSourceErrorData(failure);
    expect(data?.sourceMessage).toContain("row 3");
    expect(JSON.stringify(data)).not.toContain("no es un número");
  });

  it("una fecha escrita como texto se lee como texto: ISO se reconoce, otro formato queda como texto", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["iso", "latina"],
      [{ date: "2031-03-04" }, "04/03/2031"],
      [{ date: "2031-12-31" }, "31/12/2031"],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(columnsOf(result)).toEqual(["iso:date", "latina:text"]);
  });

  it("un cambio en la planilla se ve en la lectura siguiente", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["id", "estado"],
      [1, "abierto"],
    ]);
    const session = await open();
    expect((await readAll(session, opts(hoja))).rows).toEqual([[1, "abierto"]]);
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    target.rows = [
      ["id", "estado"],
      [1, "cerrado"],
      [2, "abierto"],
    ];
    expect((await readAll(session, opts(hoja))).rows).toEqual([
      [1, "cerrado"],
      [2, "abierto"],
    ]);
  });

  it("una hoja de medio millón de filas se lee entera (el ancho no se calcula con argumentos)", async () => {
    const { open, sheet, opts } = await rig();
    const count = 500_000;
    const hoja = sheet([["id"], ...Array.from({ length: count }, (_, i): SimCell[] => [i])]);
    const result = await readAll(await open(), opts(hoja), { limits: { maxRows: count + 1 } });
    expect(result.rows).toHaveLength(count);
    expect(result.rows.at(-1)).toEqual([count - 1]);
  }, 60_000);

  it("un rango más ancho que el tope de columnas es un error de la fuente, no del almacén", async () => {
    const { open, sheet, opts } = await rig();
    const wide = (width: number) =>
      sheet([
        Array.from({ length: width }, (_, i): SimCell => `c${i}`),
        Array.from({ length: width }, (_, i): SimCell => i),
      ]);
    const session = await open();
    const ok = await readAll(session, opts(wide(MAX_COLUMNS)));
    expect(ok.columns).toHaveLength(MAX_COLUMNS);
    const failure = await rejection(() => readAll(session, opts(wide(MAX_COLUMNS + 1))));
    expect(sourceErrorClass(failure)).toBe("configuration");
    expect(toSourceErrorData(failure)?.sourceMessage).toContain("columns wide");
  });

  it("entrega por lotes, no pasa de las filas pedidas y suma los bytes leídos", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([["id"], ...Array.from({ length: 25 }, (_, i): SimCell[] => [i + 1])]);
    const session = await open();
    const all = await readAll(session, opts(hoja), { limits: { maxBatchRows: 10 } });
    expect(all.batches).toEqual([10, 10, 5]);
    const cut = await readAll(session, opts(hoja), { limits: { maxBatchRows: 10, maxRows: 12 } });
    expect(cut.rows).toHaveLength(12);
    const cursor = await start(session, opts(hoja));
    expect(cursor.stats().bytesRead).toBeGreaterThan(0);
    await cursor.close();
  });

  it("un lote se corta también por lo que pesan sus valores ya convertidos, no solo por sus filas", async () => {
    // `1e999` son cinco caracteres en la hoja y mil cifras como decimal: una respuesta que cabe
    // en el tope de bytes daba un solo lote de miles de millones de caracteres (revisión de la
    // tarea 23). Aquí, 40 filas de 1.000 columnas: 320 KB leídos y 40 millones ya convertidos.
    const { open, sheet, opts } = await rig();
    const columns = 1000;
    const count = 40;
    const hoja = sheet([
      Array.from({ length: columns }, (_, i): SimCell => `c${i}`),
      ...Array.from({ length: count }, (): SimCell[] => new Array<SimCell>(columns).fill("1e999")),
    ]);
    const cursor = await start(await open(), opts(hoja), { limits: { maxBatchRows: 5000 } });
    expect(cursor.columns[0]?.type).toBe("decimal");
    const weights: number[] = [];
    let rows = 0;
    try {
      for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
        let chars = 0;
        for (const row of batch) {
          for (const value of row) chars += typeof value === "string" ? value.length : 0;
        }
        weights.push(chars);
        rows += batch.length;
        expect(batch[0]?.[0]).toBe(`1${"0".repeat(999)}`);
      }
    } finally {
      await cursor.close();
    }
    expect(rows).toBe(count);
    // Cada fila pesa un millón: el lote se cierra con la fila que lo hace llegar al tope.
    const rowChars = columns * 1000;
    expect(Math.max(...weights)).toBeLessThan(MAX_BATCH_CHARS + rowChars);
    // Nueve filas llegan al tope de 8 MiB: cuatro lotes de nueve y uno con las cuatro que quedan.
    expect(weights.map((chars) => chars / rowChars)).toEqual([9, 9, 9, 9, 4]);
  });
});

// ── Solo lectura ───────────────────────────────────────────────────────────────────────

describe("solo lectura", () => {
  it("la carga, la vista previa y el refresco piden solo el permiso de lectura de planillas, y nunca llaman a la API de archivos", async () => {
    const { service, open, sheet, opts } = await rig();
    const hoja = sheet([["id"], [1]]);
    const session = await open();
    // La carga y la vista previa leen; el refresco es leer otra vez con la misma sesión y con una nueva.
    await readAll(session, opts(hoja));
    await readAll(session, opts(hoja), { limits: { maxRows: 5 } });
    await readAll(await open(), opts(hoja));
    expect(service.stats.tokens).toBeGreaterThanOrEqual(2);
    expect(new Set(service.stats.scopes)).toEqual(new Set([ACCESS_SCOPE]));
    expect(ACCESS_SCOPE.endsWith(".readonly")).toBe(true);
    expect(ACCESS_SCOPE).toBe(SIM_READ_ONLY_SCOPE);
    expect(service.log.filter((request) => request.target.startsWith("/drive/"))).toEqual([]);
    expect(service.stats.writes).toBe(0);
    // Lo único que no es un GET es el cambio de la firma por la ficha.
    const notGets = service.log.filter((request) => request.method !== "GET");
    expect(notGets.map((request) => `${request.method} ${request.target}`)).toEqual(
      notGets.map(() => "POST /oauth2/token"),
    );
  });

  it("la prueba de conexión, y solo ella, pide un segundo permiso, también de solo lectura, con su propia ficha", async () => {
    const { service, open, sheet, opts, context, config } = await rig();
    const hoja = sheet([["id"], [1]]);
    await connector.test(config(), context);
    // Una ficha por permiso, en este orden: leer planillas y después ver los archivos.
    expect(service.stats.scopes).toEqual([ACCESS_SCOPE, FILES_SCOPE]);
    expect(FILES_SCOPE.endsWith(".readonly")).toBe(true);
    expect(FILES_SCOPE).toBe(SIM_FILES_READ_ONLY_SCOPE);
    // Lo que pasa después de la prueba, con la misma conexión, vuelve a pedir solo el de lectura.
    const before = service.stats.scopes.length;
    await readAll(await open(), opts(hoja));
    expect(service.stats.scopes.slice(before)).toEqual([ACCESS_SCOPE]);
    expect(service.stats.writes).toBe(0);
    const notGets = service.log.filter((request) => request.method !== "GET");
    expect(notGets.map((request) => `${request.method} ${request.target}`)).toEqual(
      notGets.map(() => "POST /oauth2/token"),
    );
  });

  it("pide los valores calculados y sin formato, y las fechas como número de serie, en una sola lectura de valores", async () => {
    const { service, open, sheet, opts } = await rig();
    const hoja = sheet([["id"], [1]]);
    await readAll(await open(), opts(hoja));
    const reads = service.log.filter((request) => request.target.includes("/values/"));
    // Una sola lectura por carga: lo que se infiere y lo que se entrega salen de la misma respuesta.
    expect(reads).toHaveLength(1);
    const params = new URL(reads[0]?.target ?? "", "http://x.invalid").searchParams;
    expect(Object.fromEntries(params)).toEqual({
      majorDimension: "ROWS",
      valueRenderOption: "UNFORMATTED_VALUE",
      dateTimeRenderOption: "SERIAL_NUMBER",
      // Sin sangría: el tope de una respuesta cuenta bytes (ADR 0128).
      prettyPrint: "false",
    });
  });

  it("la ficha va en una cabecera y nunca en una dirección, y la llave nunca sale al proveedor", async () => {
    const { service, open, sheet, opts } = await rig();
    const hoja = sheet([["id"], [1]]);
    await readAll(await open(), opts(hoja));
    for (const request of service.log) {
      expect(request.target).not.toMatch(/ya29|access_token|assertion|private_key/);
    }
    const reads = service.log.filter((request) => request.target.startsWith("/v4/"));
    expect(reads.length).toBeGreaterThan(0);
    for (const request of reads) expect(request.headers.authorization).toMatch(/^Bearer ya29\./);
  });

  it("sin planilla de prueba, la prueba salta el paso de lectura y lo dice", async () => {
    const { context, config } = await rig();
    const report = await connector.test(config({ testSpreadsheet: "" }), context);
    expect(report.ok).toBe(true);
    expect(report.steps.find((step) => step.step === "read")?.status).toBe("skipped");
  });
});

// ── write_check: advertir si la cuenta puede editar ────────────────────────────────────

describe("write_check: la prueba de conexión advierte si la cuenta puede editar", () => {
  const stepsOf = (report: TestReport) => report.steps.map((step) => `${step.step}:${step.status}`);
  const writeCheckOf = (report: TestReport) =>
    report.steps.find((step) => step.step === "write_check");
  const ALL_PASSED = [
    "resolve:passed",
    "connect:passed",
    "authenticate:passed",
    "read:passed",
    "write_check:passed",
  ];
  /** Una planilla nueva con una hoja, compartida con las cuentas que se digan. */
  const shared = (
    service: SimulatedSheets,
    readers: readonly SimulatedSheets["accounts"][keyof SimulatedSheets["accounts"]][],
    editors: readonly SimulatedSheets["accounts"][keyof SimulatedSheets["accounts"]][] = [],
  ) => service.addSpreadsheet([{ name: "Datos", rows: [["id"], [1]] }], readers, editors);
  /** La conexión de una cuenta, sin planilla de prueba salvo que se diga. */
  const as = (
    rigged: Awaited<ReturnType<typeof rig>>,
    account: SimulatedSheets["accounts"]["reader"],
    changes: Record<string, string | boolean | number> = {},
  ) => rigged.config({ credentials: account.credentials, testSpreadsheet: "", ...changes });

  it("con una cuenta lectora dice que no puede escribir, tras mirar lo que la cuenta ve", async () => {
    const { service, context, config } = await rig();
    const report = await connector.test(config(), context);
    expect(report.ok).toBe(true);
    expect(report.writeAccess).toBe("not_detected");
    expect(stepsOf(report)).toEqual(ALL_PASSED);
    expect(service.stats.fileLists).toBe(1);
  });

  it("con una cuenta editora de la planilla de prueba advierte, sin listar nada más", async () => {
    const rigged = await rig();
    const { service, context, config } = rigged;
    const mine = shared(service, [], [service.accounts.editor]);
    const report = await connector.test(
      config({ credentials: service.accounts.editor.credentials, testSpreadsheet: mine.id }),
      context,
    );
    expect(report.ok).toBe(true);
    expect(report.writeAccess).toBe("detected");
    expect(stepsOf(report)).toEqual(ALL_PASSED);
    expect(service.stats.fileLists).toBe(0);
  });

  it("si la planilla de prueba es de lectura y otra compartida con la cuenta se puede editar, advierte", async () => {
    const rigged = await rig();
    const { service, context, config } = rigged;
    const probe = shared(service, [service.accounts.editor]);
    shared(service, [], [service.accounts.editor]);
    const report = await connector.test(
      config({ credentials: service.accounts.editor.credentials, testSpreadsheet: probe.id }),
      context,
    );
    expect(report.writeAccess).toBe("detected");
    expect(report.ok).toBe(true);
    expect(service.stats.fileLists).toBe(1);
  });

  it("sin planilla de prueba también averigua: la cuenta editora advierte y la lectora no", async () => {
    const rigged = await rig();
    const { service, context } = rigged;
    shared(service, [service.accounts.nobody]);
    const reader = await connector.test(as(rigged, service.accounts.nobody), context);
    expect(reader.writeAccess).toBe("not_detected");
    expect(reader.steps.find((step) => step.step === "read")?.status).toBe("skipped");
    expect(writeCheckOf(reader)?.status).toBe("passed");
    shared(service, [], [service.accounts.nobody]);
    const editor = await connector.test(as(rigged, service.accounts.nobody), context);
    expect(editor.writeAccess).toBe("detected");
  });

  it("una cuenta con planillas en varias páginas se revisa entera: no_detected solo si ninguna se edita", async () => {
    const rigged = await rig();
    const { service, context } = rigged;
    for (let i = 0; i < 120; i += 1) shared(service, [service.accounts.nobody]);
    const report = await connector.test(as(rigged, service.accounts.nobody), context);
    expect(report.writeAccess).toBe("not_detected");
    expect(service.stats.fileLists).toBe(2);
  });

  it("una planilla editable en la segunda página se encuentra, y una en la primera corta la revisión", async () => {
    const rigged = await rig();
    const { service, context } = rigged;
    for (let i = 0; i < 119; i += 1) shared(service, [service.accounts.nobody]);
    shared(service, [], [service.accounts.nobody]);
    const late = await connector.test(as(rigged, service.accounts.nobody), context);
    expect(late.writeAccess).toBe("detected");
    expect(service.stats.fileLists).toBe(2);

    const first = await rig();
    shared(first.service, [], [first.service.accounts.nobody]);
    for (let i = 0; i < 250; i += 1) shared(first.service, [first.service.accounts.nobody]);
    const early = await connector.test(as(first, first.service.accounts.nobody), first.context);
    expect(early.writeAccess).toBe("detected");
    expect(first.service.stats.fileLists).toBe(1);
  });

  it("una cuenta que no ve ninguna planilla no da no_detected: no se miró nada", async () => {
    const rigged = await rig();
    const report = await connector.test(as(rigged, rigged.service.accounts.nobody), rigged.context);
    expect(report.ok).toBe(true);
    expect(report.writeAccess).toBe("unknown");
    // No es un fallo que mostrar: se miró y no había nada que decir.
    expect(writeCheckOf(report)?.status).toBe("skipped");
    expect(writeCheckOf(report)?.error).toBeUndefined();
  });

  it("una planilla que la cuenta edita y está en la papelera también cuenta: nunca no_detected", async () => {
    const rigged = await rig();
    const { service, context } = rigged;
    shared(service, [service.accounts.nobody]);
    const binned = shared(service, [], [service.accounts.nobody]);
    binned.trashed = true;
    // En la papelera sigue compartida como editora: la cuenta todavía puede escribir en ella.
    const report = await connector.test(as(rigged, service.accounts.nobody), context);
    expect(report.writeAccess).toBe("detected");
    expect(stepsOf(report)).toContain("write_check:passed");
    // Y si la de la papelera es de solo lectura, se miró todo y no hay nada que advertir.
    binned.editors.clear();
    const reader = await connector.test(as(rigged, service.accounts.nobody), context);
    expect(reader.writeAccess).toBe("not_detected");
  });

  describe("el tope de planillas y el plazo salen de la configuración de la conexión", () => {
    it("con más planillas que el tope y ninguna editable, unknown con su motivo; el tope exacto sí alcanza", async () => {
      const rigged = await rig();
      const { service, context } = rigged;
      const small = { writeCheckMaxFiles: 3 };
      for (let i = 0; i < 3; i += 1) shared(service, [service.accounts.nobody]);
      const exact = await connector.test(as(rigged, service.accounts.nobody, small), context);
      expect(exact.writeAccess).toBe("not_detected");

      shared(service, [service.accounts.nobody]);
      const over = await connector.test(as(rigged, service.accounts.nobody, small), context);
      expect(over.ok).toBe(true);
      expect(over.writeAccess).toBe("unknown");
      expect(writeCheckOf(over)?.status).toBe("skipped");
      expect(writeCheckOf(over)?.error?.errorClass).toBe("limit_exceeded");
    });

    it("una planilla editable dentro del tope se advierte aunque haya más", async () => {
      const rigged = await rig();
      const { service, context } = rigged;
      shared(service, [], [service.accounts.nobody]);
      for (let i = 0; i < 6; i += 1) shared(service, [service.accounts.nobody]);
      const report = await connector.test(
        as(rigged, service.accounts.nobody, { writeCheckMaxFiles: 3 }),
        context,
      );
      expect(report.writeAccess).toBe("detected");
    });

    it("sin el campo usa los valores por defecto, que el manifiesto declara con su mínimo y su máximo", () => {
      const field = (key: string) =>
        connector.manifest.config.fields.find((one) => one.key === key);
      expect(field("writeCheckMaxFiles")).toMatchObject({
        kind: "integer",
        advanced: true,
        default: WRITE_CHECK_MAX_FILES,
        min: 1,
      });
      expect(field("writeCheckMaxSeconds")).toMatchObject({
        kind: "integer",
        advanced: true,
        default: WRITE_CHECK_MAX_SECONDS,
        min: 1,
        max: WRITE_CHECK_SECONDS_CEILING,
      });
      expect(WRITE_CHECK_MAX_SECONDS).toBeLessThanOrEqual(WRITE_CHECK_SECONDS_CEILING);
    });

    it("el contrato rechaza un tope o un plazo fuera de lo que el manifiesto declara, antes de llegar al conector", async () => {
      const rigged = await rig();
      for (const changes of [
        { writeCheckMaxFiles: 0 },
        { writeCheckMaxFiles: 5001 },
        { writeCheckMaxFiles: 1.5 },
        { writeCheckMaxSeconds: 0 },
        { writeCheckMaxSeconds: WRITE_CHECK_SECONDS_CEILING + 1 },
        { writeCheckMaxSeconds: -1 },
      ]) {
        const failure = await rejection(() =>
          connector.test(rigged.config(changes), rigged.context),
        );
        expect(failure).toMatchObject({ code: "validation_failed" });
      }
    });
  });

  describe("si no se averigua, unknown con su motivo y la conexión se puede usar igual", () => {
    /** Lo que se tiene que cumplir cuando la revisión no pudo hacerse. */
    async function expectUnknown(
      rigged: Awaited<ReturnType<typeof rig>>,
      reason: string,
      changes: Record<string, string | boolean | number> = {},
    ) {
      const { service, context, config, open, sheet, opts } = rigged;
      const report = await connector.test(config(changes), context);
      expect(report.ok).toBe(true);
      expect(report.writeAccess).toBe("unknown");
      const read = changes.testSpreadsheet === "" ? "read:skipped" : "read:passed";
      expect(stepsOf(report)).toEqual([...ALL_PASSED.slice(0, 3), read, "write_check:skipped"]);
      expect(writeCheckOf(report)?.error?.errorClass).toBe(reason);
      // La conexión se puede usar igual: se abre y se lee con el permiso de lectura de planillas.
      const hoja = sheet([["id"], [1]]);
      const result = await readAll(await open(changes), opts(hoja));
      expect(result.rows).toEqual([[1]]);
      expect(service.stats.writes).toBe(0);
      return report;
    }

    it("el segundo permiso no se concede", async () => {
      const rigged = await rig();
      rigged.service.deniedScopes.add(SIM_FILES_READ_ONLY_SCOPE);
      await expectUnknown(rigged, "permission");
      // El permiso de lectura de planillas sí se concedió y es el único con el que se leyó.
      expect(new Set(rigged.service.stats.scopes)).toEqual(new Set([ACCESS_SCOPE]));
    });

    it("la API de archivos no está habilitada en el proyecto de la cuenta", async () => {
      const rigged = await rig();
      rigged.service.filesApiEnabled = false;
      await expectUnknown(rigged, "permission");
    });

    it.each([
      [401, "authentication"],
      [403, "permission"],
      [404, "configuration"],
      [500, "unavailable"],
      [503, "unavailable"],
    ] as const)("el proveedor de archivos responde %s", async (status, reason) => {
      const rigged = await rig();
      rigged.service.intercept = ({ path }) =>
        path.startsWith("/drive/") ? { status, body: { error: { status: "X" } } } : undefined;
      await expectUnknown(rigged, reason);
    });

    it("el proveedor de archivos pide esperar siempre y la revisión se rinde como límite", async () => {
      const rigged = await rig();
      rigged.service.intercept = ({ path }) =>
        path.startsWith("/drive/")
          ? { status: 429, headers: { "retry-after": "0" }, body: { error: { status: "X" } } }
          : undefined;
      await expectUnknown(rigged, "limit_exceeded");
    });

    /** Una planilla que la cuenta solo lee, como la entrega la lista. */
    const READ_ONLY = { capabilities: { canEdit: false } };

    it.each([
      ["algo que no es una lista", "no es una lista"],
      ["una lista sin el dato de si se edita", { files: [{}], incompleteSearch: false }],
      [
        "un dato de edición que no es sí o no",
        { files: [{ capabilities: { canEdit: "sí" } }], incompleteSearch: false },
      ],
      ["una búsqueda que dice ser incompleta", { files: [READ_ONLY], incompleteSearch: true }],
      // Sin el dato, o con uno que no es `false`, no se sabe si se vio todo: nunca `not_detected`.
      ["una lista que no dice si la búsqueda fue completa", { files: [READ_ONLY] }],
      [
        "un dato de búsqueda completa que no es sí o no",
        { files: [READ_ONLY], incompleteSearch: "false" },
      ],
      ["un dato de búsqueda completa vacío", { files: [READ_ONLY], incompleteSearch: null }],
      [
        "una página siguiente que no se entiende",
        { files: [], incompleteSearch: false, nextPageToken: "" },
      ],
    ] as const)(
      "el proveedor de archivos responde %s: nunca se dice que no se puede escribir",
      async (_name, body) => {
        const rigged = await rig();
        rigged.service.intercept = ({ path }) =>
          path === "/drive/v3/files" ? { status: 200, body } : undefined;
        await expectUnknown(rigged, "unavailable", { testSpreadsheet: "" });
      },
    );

    it("el proveedor de archivos corta la respuesta a la mitad", async () => {
      const rigged = await rig();
      rigged.service.intercept = ({ path }) =>
        path.startsWith("/drive/") ? { status: 200, cut: true } : undefined;
      await expectUnknown(rigged, "unavailable");
    });

    it("el servidor de archivos no responde: se corta con el plazo de la revisión, no el de la prueba", async () => {
      const rigged = await rig();
      rigged.service.filesDelayMs = Number.POSITIVE_INFINITY;
      const startedAt = Date.now();
      const report = await connector.test(
        rigged.config({ writeCheckMaxSeconds: 1 }),
        rigged.context,
      );
      expect(Date.now() - startedAt).toBeLessThan(5_000);
      expect(report.ok).toBe(true);
      expect(report.writeAccess).toBe("unknown");
      expect(writeCheckOf(report)?.status).toBe("skipped");
      expect(writeCheckOf(report)?.error?.errorClass).toBe("timeout");
      await expect.poll(() => rigged.service.stats.inFlight).toBe(0);
    });

    describe("el nombre del servidor de archivos no se resuelve nunca", () => {
      const FILES_HOST = "archivos.ejemplo.test";
      /** La puerta de verdad, con un resolvedor que no contesta hasta que la prueba lo suelta. */
      async function unresolved() {
        const rigged = await rig();
        let asked = () => {};
        const askedFor = new Promise<void>((resolve) => {
          asked = resolve;
        });
        let release = () => {};
        const never = new Promise<readonly string[]>((resolve) => {
          release = () => resolve([]);
        });
        // Sin `timeoutMs`: el plazo de la puerta (30 s) no es el que corta.
        const network = createGuardedNetwork({
          policy: DEFAULT_NETWORK_POLICY,
          resolve: (host) => {
            if (host === FILES_HOST) asked();
            return never;
          },
        });
        const port = new URL(rigged.service.origin).port;
        const config = (seconds: number) =>
          rigged.config({
            driveUrl: `http://${FILES_HOST}:${port}`,
            writeCheckMaxSeconds: seconds,
          });
        return { ...rigged, network, config, askedFor, release };
      }

      it("se corta con el plazo de la revisión: unknown con su motivo, y la prueba entrega su informe", async () => {
        const { context, network, config, askedFor, release } = await unresolved();
        try {
          const report = await connector.test(config(1), { ...context, network });
          await askedFor;
          expect(report.ok).toBe(true);
          expect(report.writeAccess).toBe("unknown");
          expect(stepsOf(report)).toEqual([...ALL_PASSED.slice(0, 4), "write_check:skipped"]);
          expect(writeCheckOf(report)?.error).toMatchObject({
            errorClass: "timeout",
            message: "The check of the permissions ran out of time",
          });
        } finally {
          release();
        }
      });

      it("quien cancela la prueba mientras se pregunta por el nombre la recibe cancelada", async () => {
        const { context, network, config, askedFor, release } = await unresolved();
        const controller = new AbortController();
        try {
          // Con el plazo más largo de la revisión: lo que corta es la cancelación.
          const running = connector.test(config(WRITE_CHECK_SECONDS_CEILING), {
            ...context,
            network,
            signal: controller.signal,
          });
          const outcome = expect(running).rejects.toThrow("cancelada por quien la pidió");
          await askedFor;
          controller.abort(new Error("cancelada por quien la pidió"));
          await outcome;
        } finally {
          release();
        }
      });
    });

    it("el servidor de archivos no se alcanza", async () => {
      const rigged = await rig();
      await expectUnknown(rigged, "unavailable", { driveUrl: "http://127.0.0.1:1" });
    });

    it("la dirección de la API de archivos es de una red que la instalación no permite: no se le manda la credencial", async () => {
      const rigged = await rig();
      await expectUnknown(rigged, "configuration", { driveUrl: "http://169.254.169.254" });
      // Ni siquiera se pidió la ficha del segundo permiso: la puerta a la red rechazó antes.
      expect(rigged.service.stats.scopes.every((scope) => scope === ACCESS_SCOPE)).toBe(true);
    });

    it("la dirección de la API de archivos con usuario, con parámetros o que no lo es", async () => {
      for (const driveUrl of [
        "http://usuario:clave@127.0.0.1:9",
        "http://127.0.0.1:9/?x=1",
        "esto no es una dirección",
      ]) {
        const rigged = await rig();
        const report = await expectUnknown(rigged, "configuration", { driveUrl });
        expect(JSON.stringify(report)).not.toContain("usuario");
        expect(JSON.stringify(report)).not.toContain(driveUrl);
        expect(rigged.service.stats.scopes.every((scope) => scope === ACCESS_SCOPE)).toBe(true);
      }
    });
  });

  it("quien cancela la prueba mientras se revisa la recibe cancelada, no como unknown", async () => {
    const rigged = await rig();
    rigged.service.filesDelayMs = Number.POSITIVE_INFINITY;
    const controller = new AbortController();
    const running = connector.test(rigged.config(), {
      ...rigged.context,
      signal: controller.signal,
    });
    const outcome = expect(running).rejects.toThrow("cancelada por quien la pidió");
    setTimeout(() => controller.abort(new Error("cancelada por quien la pidió")), 150);
    await outcome;
    await expect.poll(() => rigged.service.stats.inFlight).toBe(0);
  });

  it("de las planillas que la cuenta ve no se pide ni sale ningún nombre, identificador ni dirección", async () => {
    const rigged = await rig();
    const { service, context, config, logs } = rigged;
    const mine = service.addSpreadsheet(
      [{ name: "HojaConNombreDistintivo", rows: [["id"], [1]] }],
      [service.accounts.editor],
      [],
    );
    const report = await connector.test(
      config({ credentials: service.accounts.editor.credentials, testSpreadsheet: mine.id }),
      context,
    );
    const asked = service.log.filter((request) => request.target.startsWith("/drive/"));
    expect(asked.length).toBeGreaterThan(0);
    for (const request of asked) {
      expect(request.method).toBe("GET");
      const fields = new URL(request.target, "http://x.invalid").searchParams.get("fields") ?? "";
      expect(fields).toMatch(
        /^(capabilities\/canEdit|nextPageToken,incompleteSearch,files\/capabilities\/canEdit)$/,
      );
      expect(request.headers.authorization).toMatch(/^Bearer ya29\./);
    }
    const everything = JSON.stringify([report, logs.logged]);
    expect(everything).not.toContain(mine.id);
    expect(everything).not.toContain(service.suite.id);
    expect(everything).not.toContain("HojaConNombreDistintivo");
    expect(everything).not.toContain("Planilla inventada");
  });

  it("un error de la revisión no repite la respuesta del proveedor de archivos", async () => {
    const rigged = await rig();
    rigged.service.intercept = ({ path }) =>
      path.startsWith("/drive/")
        ? { status: 500, body: { error: { message: "HojaConNombreDistintivo ya29.abc" } } }
        : undefined;
    const report = await connector.test(rigged.config(), rigged.context);
    expect(JSON.stringify(report)).not.toContain("HojaConNombreDistintivo");
    expect(JSON.stringify(report)).not.toMatch(/ya29\./);
  });

  describe("la dirección de la API de archivos, sin red", () => {
    /** Una red que dice a dónde se llamó y nunca contesta. */
    function recording() {
      const calls: string[] = [];
      const network: ConnectorNetwork = {
        endpoint: vi.fn(async (target) => {
          calls.push(`endpoint ${target.host}:${target.port}`);
          return { host: "203.0.113.9", port: target.port, serverName: target.host };
        }),
        fetch: vi.fn(async (input) => {
          calls.push(`fetch ${new URL(String(input)).host}`);
          throw new SourceError("unavailable", "No hay red en esta prueba");
        }),
      };
      return { network, calls };
    }
    const base = (
      credentials: string,
      changes: Record<string, string | boolean | number> = {},
    ) => ({
      provider: "google-sheets",
      credentials,
      apiUrl: "https://api.ejemplo.test",
      tokenUrl: "https://acceso.ejemplo.test/ficha",
      ...changes,
    });
    const check = (session: ReturnType<typeof googleSheets.open>) =>
      session.checkWrite({
        spreadsheet: null,
        maxFiles: 5,
        signal: new AbortController().signal,
      });

    it("sin dirección usa la pública y la pasa por la puerta a la red antes de mandar nada", async () => {
      const { service } = await rig();
      const { network, calls } = recording();
      const session = googleSheets.open(base(service.accounts.reader.credentials), network);
      const failure = await rejection(() => check(session));
      expect(sourceErrorClass(failure)).toBe("unavailable");
      expect(calls[0]).toBe("endpoint www.googleapis.com:443");
      // Lo único que sale es el cambio del pedido firmado, a la dirección de la ficha.
      expect(calls.filter((call) => call.startsWith("fetch"))).toEqual([
        "fetch acceso.ejemplo.test",
      ]);
    });

    it("con http, sin permitirlo, se rechaza antes de tocar la red", async () => {
      const { service } = await rig();
      const { network, calls } = recording();
      const session = googleSheets.open(
        base(service.accounts.reader.credentials, { driveUrl: "http://archivos.ejemplo.test" }),
        network,
      );
      const failure = await rejection(() => check(session));
      expect(sourceErrorClass(failure)).toBe("configuration");
      expect(calls).toEqual([]);
    });

    it("una dirección que la puerta a la red rechaza no recibe la credencial", async () => {
      const { service } = await rig();
      const { network, calls } = recording();
      vi.mocked(network.endpoint).mockRejectedValueOnce(
        new SourceError("configuration", "That destination is not allowed"),
      );
      const session = googleSheets.open(
        base(service.accounts.reader.credentials, { driveUrl: "https://archivos.ejemplo.test" }),
        network,
      );
      const failure = await rejection(() => check(session));
      expect(sourceErrorClass(failure)).toBe("configuration");
      expect(calls).toEqual([]);
    });
  });

  describe("lo guardado con la versión 1 sigue sirviendo", () => {
    it("sin la dirección de la API de archivos se lee tal cual, y el conector sube su versión", () => {
      expect(connector.manifest.settingsVersion).toBe(2);
      expect(Object.keys(connector.upgrades)).toEqual(["1"]);
      const stored = {
        provider: "google-sheets",
        credentials: "{}",
        apiUrl: "https://api.ejemplo.test",
        tokenUrl: "https://acceso.ejemplo.test/ficha",
        testSpreadsheet: "1PlanillaInventada0123456789",
        allowPlainHttp: false,
      };
      // Se lee tal cual, con los valores por defecto de lo que la versión 2 sumó (y sin inventar
      // la dirección de la API de archivos: sin ella se usa la pública).
      expect(readStoredConfig(connector, { settingsVersion: 1, values: stored })).toEqual({
        ...stored,
        writeCheckMaxFiles: WRITE_CHECK_MAX_FILES,
        writeCheckMaxSeconds: WRITE_CHECK_MAX_SECONDS,
      });
      // Y la versión 2 lo acepta con la dirección nueva.
      const withDrive = { ...stored, driveUrl: "https://archivos.ejemplo.test" };
      expect(readStoredConfig(connector, { settingsVersion: 2, values: withDrive })).toMatchObject(
        withDrive,
      );
    });
  });
});

// ── Fallas del proveedor ───────────────────────────────────────────────────────────────

describe("fallas del proveedor", () => {
  const reply = (service: SimulatedSheets, on: (path: string) => Intercepted | undefined) => {
    service.intercept = ({ path }) => on(path);
  };
  const readsOnly = (path: string) => path.startsWith("/v4/");

  it("una ficha rechazada a mitad de camino se pide de nuevo, una sola vez", async () => {
    const { service, open, sheet, opts } = await rig();
    const hoja = sheet([["id"], [1]]);
    const session = await open();
    const before = service.stats.tokens;
    let rejected = 0;
    reply(service, (path) => {
      if (!readsOnly(path) || rejected > 0) return undefined;
      rejected += 1;
      return { status: 401, body: { error: { code: 401, status: "UNAUTHENTICATED" } } };
    });
    expect((await readAll(session, opts(hoja))).rows).toEqual([[1]]);
    expect(service.stats.tokens).toBe(before + 1);
    // Si el proveedor la sigue rechazando, es la credencial.
    reply(service, (path) =>
      readsOnly(path) ? { status: 401, body: { error: { status: "UNAUTHENTICATED" } } } : undefined,
    );
    expect(sourceErrorClass(await rejection(() => readAll(session, opts(hoja))))).toBe(
      "authentication",
    );
  });

  it.each([
    [403, "permission"],
    [404, "configuration"],
    [500, "unavailable"],
    [503, "unavailable"],
    [504, "timeout"],
    [418, "configuration"],
  ] as const)(
    "el estado %i se informa como %s, con un mensaje fijo",
    async (status, errorClass) => {
      const { service, open, sheet, opts } = await rig();
      const hoja = sheet([["id"], [1]]);
      const session = await open();
      reply(service, (path) =>
        readsOnly(path)
          ? { status, body: { error: { message: "texto del proveedor con secreto-xyz" } } }
          : undefined,
      );
      const failure = await rejection(() => readAll(session, opts(hoja)));
      expect(sourceErrorClass(failure)).toBe(errorClass);
      const data = toSourceErrorData(failure);
      // Ni el mensaje fijo ni el de la fuente repiten lo que dijo el proveedor.
      expect(JSON.stringify(data)).not.toContain("secreto-xyz");
      expect(data?.sourceMessage).toContain(`HTTP ${status}`);
    },
  );

  it("pasarse de la cuota es limit_exceeded, también cuando el proveedor lo dice con un 403", async () => {
    const { service, open, sheet, opts } = await rig();
    const hoja = sheet([["id"], [1]]);
    const session = await open();
    reply(service, (path) =>
      readsOnly(path)
        ? { status: 403, body: { error: { code: 403, status: "RESOURCE_EXHAUSTED" } } }
        : undefined,
    );
    expect(sourceErrorClass(await rejection(() => readAll(session, opts(hoja))))).toBe(
      "limit_exceeded",
    );
  });

  it("un 429 que pide esperar se reintenta, y uno que no cede es limit_exceeded", async () => {
    const { service, open, sheet, opts } = await rig();
    const hoja = sheet([["id"], [1]]);
    const session = await open();
    let throttled = 0;
    reply(service, (path) => {
      if (!readsOnly(path) || throttled >= 2) return undefined;
      throttled += 1;
      return {
        status: 429,
        headers: { "retry-after": "0" },
        body: { error: { status: "RESOURCE_EXHAUSTED" } },
      };
    });
    expect((await readAll(session, opts(hoja))).rows).toEqual([[1]]);
    expect(throttled).toBe(2);
    reply(service, (path) =>
      readsOnly(path) ? { status: 429, headers: { "retry-after": "0" } } : undefined,
    );
    expect(sourceErrorClass(await rejection(() => readAll(session, opts(hoja))))).toBe(
      "limit_exceeded",
    );
  });

  it("una respuesta cortada a la mitad es un error, nunca una tabla con lo que alcanzó a llegar", async () => {
    const { service, open, sheet, opts } = await rig();
    const hoja = sheet([["id"], [1]]);
    const session = await open();
    reply(service, (path) => (readsOnly(path) ? { status: 200, cut: true } : undefined));
    const failure = await rejection(() => readAll(session, opts(hoja)));
    expect(sourceErrorClass(failure)).toBe("unavailable");
  });

  it.each([
    ["algo que no es JSON", "esto no es json"],
    ["una lista en vez de un objeto", [1, 2]],
    ["valores que no son una lista", { values: "no" }],
    ["una fila que no es una lista", { values: ["no"] }],
    ["una celda de un tipo que no existe", { values: [[{ raro: true }]] }],
  ] as const)("%s es un error del proveedor, no una tabla", async (_name, body) => {
    const { service, open, sheet, opts } = await rig();
    const hoja = sheet([["id"], [1]]);
    const session = await open();
    reply(service, (path) => (readsOnly(path) ? { status: 200, body } : undefined));
    expect(sourceErrorClass(await rejection(() => readAll(session, opts(hoja))))).toBe(
      "unavailable",
    );
  });

  it("una redirección no se sigue: la credencial no sale del proveedor elegido", async () => {
    const { service, open, sheet, opts } = await rig();
    const hoja = sheet([["id"], [1]]);
    const session = await open();
    reply(service, (path) =>
      readsOnly(path)
        ? { status: 302, headers: { location: "http://127.0.0.1:1/robo" } }
        : undefined,
    );
    expect(sourceErrorClass(await rejection(() => readAll(session, opts(hoja))))).toBe(
      "configuration",
    );
    expect(service.log.filter((request) => request.target.includes("robo"))).toEqual([]);
  });

  it("pasarse del tope de bytes es limit_exceeded: nunca una hoja cortada", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["id", "texto"],
      ...Array.from({ length: 50 }, (_, i): SimCell[] => [i, "x".repeat(40)]),
    ]);
    const failure = await rejection(async () =>
      readAll(await open(), opts(hoja), { limits: { maxBytesRead: 200 } }),
    );
    expect(sourceErrorClass(failure)).toBe("limit_exceeded");
  });

  it("una hoja o un rango que no existen son configuración, y uno mal escrito ni llega al proveedor", async () => {
    const { service, open, sheet, opts } = await rig();
    const hoja = sheet([["id"], [1]]);
    const session = await open();
    expect(
      sourceErrorClass(
        await rejection(() => readAll(session, { ...opts(hoja), sheet: "No existe" })),
      ),
    ).toBe("configuration");
    const reads = service.stats.requests;
    for (const bad of [
      { range: "A1:ZZZZ99999999" },
      { range: "A1;B2" },
      { range: "'x'!A1" },
      { sheet: "x".repeat(101) },
      { spreadsheet: "no es un identificador" },
      { spreadsheet: "https://otro.ejemplo.test/spreadsheets/d/abcdefghijk" },
    ]) {
      const failure = await rejection(() => readAll(session, { ...opts(hoja), ...bad }));
      expect(sourceErrorClass(failure), JSON.stringify(bad)).toBe("configuration");
    }
    // Una hoja sin nombre, o con un salto de línea, ni siquiera llega al conector: el contrato
    // revisa las opciones antes.
    for (const sheet of ["", "con\ncontrol"]) {
      await expect(readAll(session, { ...opts(hoja), sheet })).rejects.toBeDefined();
    }
    expect(service.stats.requests).toBe(reads);
  });

  it("cancelar a mitad de la lectura la corta y el proveedor deja de trabajar", async () => {
    const { service, open, opts } = await rig();
    const session = await open();
    const controller = new AbortController();
    const pending = start(session, opts({ id: service.suite.id, name: "lenta" }), {
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(service.stats.inFlight).toBeGreaterThan(0);
    controller.abort(new Error("cancelado"));
    await expect(pending).rejects.toThrow("cancelado");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(service.stats.inFlight).toBe(0);
  });

  it("una sesión cerrada no lee, y cerrarla corta la lectura que espera", async () => {
    const { service, open, opts } = await rig();
    const session = await open();
    const pending = start(session, opts({ id: service.suite.id, name: "lenta" }));
    pending.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await session.close();
    await expect(pending).rejects.toBeDefined();
    await expect(
      start(session, opts({ id: service.suite.id, name: "tipos" })),
    ).rejects.toBeDefined();
  });

  it("no se lee nada que no sea una hoja: ni un archivo subido ni un recurso de catálogo", async () => {
    const { service, open, opts } = await rig();
    const session = await open();
    const read = session.read;
    if (!read) throw new Error("the session has no read method");
    const call = { signal: new AbortController().signal };
    const base = { options: opts({ id: service.suite.id, name: "x" }), limits: WIDE };
    expect(
      sourceErrorClass(
        await rejection(() => read.call(session, { ...base, resource: ["a"] }, call)),
      ),
    ).toBe("configuration");
  });
});

// ── La credencial ──────────────────────────────────────────────────────────────────────

describe("la credencial", () => {
  it("una llave que el proveedor no reconoce falla al abrir, como autenticación", async () => {
    const { service, open } = await rig();
    const failure = await rejection(() =>
      open({ credentials: service.accounts.stranger.credentials }),
    );
    expect(sourceErrorClass(failure)).toBe("authentication");
  });

  it("un archivo que no es una llave de cuenta de servicio es configuración, sin repetirlo", async () => {
    const { open } = await rig();
    const failure = await rejection(() => open({ credentials: '{"no":"es una llave"}' }));
    expect(sourceErrorClass(failure)).toBe("configuration");
    expect(JSON.stringify(toSourceErrorData(failure))).not.toContain("es una llave");
  });

  it.each([
    ["http sin permitirlo", { allowPlainHttp: false }],
    ["una dirección con usuario", { apiUrl: "https://usuario:clave@api.ejemplo.test" }],
    ["una dirección con parámetros", { tokenUrl: "https://acceso.ejemplo.test/ficha?x=1" }],
    ["una dirección que no lo es", { apiUrl: "esto no es una dirección" }],
  ] as const)("%s se rechaza al abrir, antes de pedir nada", async (_name, changes) => {
    const { service, open } = await rig();
    const before = service.stats.requests;
    const failure = await rejection(() => open(changes));
    expect(sourceErrorClass(failure)).toBe("configuration");
    expect(service.stats.requests).toBe(before);
  });

  it("un proveedor que el conector no conoce es configuración, sin repetir lo escrito", () => {
    const failure = (() => {
      try {
        providerOf({ provider: "proveedor-secreto-77" });
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect(failure).toBeInstanceOf(SourceError);
    expect(sourceErrorClass(failure)).toBe("configuration");
    expect(JSON.stringify(toSourceErrorData(failure))).not.toContain("proveedor-secreto-77");
  });

  it("la llave, el pedido firmado y la ficha no salen en ningún mensaje de error ni en el registro", async () => {
    const { service, open, sheet, opts, config, context, logs } = await rig();
    const hoja = sheet([["id"], [1]]);
    const key = (JSON.parse(service.accounts.reader.credentials) as { private_key: string })
      .private_key;
    const body = key.split("\n").filter((line) => line.length > 20)[0] ?? "";
    expect(body.length).toBeGreaterThan(20);
    const seen: string[] = [];
    const note = (error: unknown) =>
      seen.push(JSON.stringify(toSourceErrorData(error) ?? String(error)));
    const session = await open();
    // Fallas en cada punto donde pasa la ficha o la firma.
    for (const status of [400, 401, 403, 404, 429, 500, 503]) {
      service.intercept = ({ path }) =>
        path === "/oauth2/token" || path.startsWith("/v4/") || path.startsWith("/drive/")
          ? {
              status,
              headers: status === 429 ? { "retry-after": "0" } : {},
              body: { error: "echo", detail: `${key} ya29.abc Bearer ya29.abc` },
            }
          : undefined;
      note(await rejection(() => readAll(session, opts(hoja))));
      note(await rejection(() => open()));
      const report = await connector.test(config(), context);
      seen.push(JSON.stringify(report));
    }
    service.intercept = null;
    note(await rejection(() => open({ credentials: service.accounts.stranger.credentials })));
    const all = [...seen, JSON.stringify(logs.logged)].join("\n");
    expect(all).not.toContain(body);
    expect(all).not.toContain(key.slice(0, 40));
    expect(all).not.toMatch(/ya29\./);
    expect(all).not.toContain(service.accounts.reader.credentials);
    expect(all).not.toContain("echo");
  });
});

// ── Lo propio del adaptador ────────────────────────────────────────────────────────────

describe("el adaptador de Google Sheets", () => {
  it("de lo que escribe la persona saca el identificador, y nada más", () => {
    const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
    expect(googleSheets.spreadsheetOf(id)).toBe(id);
    expect(googleSheets.spreadsheetOf(` ${id} `)).toBe(id);
    expect(
      googleSheets.spreadsheetOf(
        `https://docs.google.com/spreadsheets/d/${id}/edit?usp=sharing#gid=0`,
      ),
    ).toBe(id);
    for (const bad of [
      "",
      "corto",
      "con espacios en el medio de la planilla",
      `http://docs.google.com/spreadsheets/d/${id}`,
      `https://docs.google.com.otro.ejemplo.test/spreadsheets/d/${id}`,
      `https://docs.google.com/document/d/${id}`,
    ]) {
      expect(() => googleSheets.spreadsheetOf(bad), bad).toThrow();
    }
  });

  it("revisa la hoja y el rango sin tocar la red", () => {
    const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
    expect(googleSheets.targetOf({ spreadsheet: id, sheet: "Ventas", range: "" })).toEqual({
      spreadsheet: id,
      sheet: "Ventas",
      range: null,
    });
    for (const range of ["A1:F500", "A:F", "3:200", "b2", "$A$1:$B$2"]) {
      expect(
        googleSheets.targetOf({ spreadsheet: id, sheet: "Ventas", range }).range,
        range,
      ).not.toBeNull();
    }
    expect(
      googleSheets.targetOf({ spreadsheet: id, sheet: "Ventas", range: "$A$1:$B$2" }).range,
    ).toBe("A1:B2");
  });
});

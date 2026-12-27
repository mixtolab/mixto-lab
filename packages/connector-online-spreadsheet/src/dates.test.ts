/**
 * Las fechas de una planilla (ADR 0128): una celda es fecha por su formato, no por cómo se
 * muestra, así que llega igual en cualquier idioma. Contra el proveedor simulado, que da números
 * de serie y formatos por celda y muestra las fechas según el idioma de la planilla, como la
 * documentación pública del proveedor.
 */
import {
  type AnyConnector,
  type CommonType,
  type ConnectorContext,
  type ConnectorSession,
  type ExecutionLimits,
  type FieldValues,
  type ResultCursor,
  type Row,
  sourceErrorClass,
} from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { createTestContext } from "@mixto/connectors/testing";
import { afterEach, describe, expect, it } from "vitest";
import { createOnlineSpreadsheetConnector } from "./connector";
import { MAX_READ_ATTEMPTS } from "./providers/google-sheets";
import {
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

async function rig() {
  const service = await startSimulatedSheets();
  services.push(service);
  const network = createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY, timeoutMs: 5_000 });
  const logs = createTestContext();
  const context: ConnectorContext = { signal: logs.signal, network, log: logs.log };
  const open = async () => {
    const session = await connector.open(sheetsConfig(service, service.accounts.reader), context);
    sessions.push(session);
    return session;
  };
  const sheet = (
    rows: SimCell[][],
    properties?: { locale?: string; timeZone?: string },
    name = "Pedidos",
  ) => {
    const created = service.addSpreadsheet(
      [{ name, rows }],
      [service.accounts.reader],
      [],
      properties,
    );
    return { id: created.id, name, created };
  };
  const opts = (target: { id: string; name: string }, more: FieldValues = {}): FieldValues => ({
    spreadsheet: target.id,
    sheet: target.name,
    ...more,
  });
  return { service, logs, open, sheet, opts };
}

async function readAll(
  session: ConnectorSession,
  options: FieldValues,
  extra: {
    limits?: Partial<ExecutionLimits>;
    typeOverrides?: Readonly<Record<string, CommonType>>;
  } = {},
): Promise<{ columns: string[]; rows: Row[]; bytesRead: number }> {
  const read = session.read;
  if (!read) throw new Error("the session has no read method");
  const cursor: ResultCursor = await read.call(
    session,
    {
      options,
      limits: { ...WIDE, ...extra.limits },
      ...(extra.typeOverrides ? { typeOverrides: extra.typeOverrides } : {}),
    },
    { signal: new AbortController().signal },
  );
  const rows: Row[] = [];
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      rows.push(...batch);
    }
    return {
      columns: cursor.columns.map((column) => `${column.name}:${column.type}`),
      rows,
      bytesRead: cursor.stats().bytesRead ?? 0,
    };
  } finally {
    await cursor.close();
  }
}

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return expect.unreachable("it should have failed");
}

/** Cuántas lecturas de valores y de formatos hizo el proveedor. */
const asked = (service: SimulatedSheets) => ({
  values: service.stats.reads,
  formats: service.stats.gridReads,
});

// ── La condición del issue: la fecha sale igual en cualquier idioma ─────────────────────

describe("una columna de fechas con el formato que el proveedor pone solo", () => {
  it.each(["es_ES", "en_US", "de_DE"] as const)(
    "en una planilla %s llega como date con la fecha correcta",
    async (locale) => {
      const { open, sheet, opts } = await rig();
      const hoja = sheet(
        [
          ["id", "fecha"],
          [1, { date: "2031-03-04" }],
          [2, { date: "2031-12-31" }],
          [3, { date: "2032-02-29" }],
        ],
        { locale },
      );
      const result = await readAll(await open(), opts(hoja));
      expect(result.columns).toEqual(["id:integer", "fecha:date"]);
      expect(result.rows).toEqual([
        [1, "2031-03-04"],
        [2, "2031-12-31"],
        [3, "2032-02-29"],
      ]);
    },
  );

  it("la premisa: la planilla de cada idioma muestra la misma fecha de forma distinta (lo que antes llegaba como texto)", async () => {
    const { service, sheet } = await rig();
    const shown = new Map<string, unknown>();
    for (const locale of ["es_ES", "en_US", "de_DE"]) {
      const hoja = sheet([["fecha"], [{ date: "2031-03-04" }]], { locale });
      const answer = service.peek(hoja.id, "Pedidos", {
        valueRender: "UNFORMATTED_VALUE",
        dateRender: "FORMATTED_STRING",
      });
      shown.set(locale, answer[1]?.[0]);
    }
    expect(Object.fromEntries(shown)).toEqual({
      es_ES: "04/03/2031",
      en_US: "3/4/2031",
      de_DE: "04.03.2031",
    });
  });

  it("una fecha con un patrón propio, aunque sea ISO, llega igual", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["fecha"],
      [{ serial: 47_911, format: "DATE", pattern: "yyyy-MM-dd" }],
      [{ serial: 47_912, format: "DATE", pattern: "yyyy-MM-dd" }],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["fecha:date"]);
    expect(result.rows).toEqual([["2031-03-04"], ["2031-03-05"]]);
  });
});

// ── Fecha, fecha y hora, y hora ────────────────────────────────────────────────────────

describe("a qué tipo va cada formato", () => {
  it("fecha con hora es una hora de reloj sin zona, y la zona de la planilla no entra", async () => {
    const { open, sheet, opts } = await rig();
    const rows: SimCell[][] = [
      ["visto"],
      [{ datetime: "2031-03-04T08:15:30" }],
      [{ datetime: "2031-03-04T00:00:00" }],
      [{ datetime: "2031-10-26T23:59:59.5" }],
    ];
    const results = [];
    for (const timeZone of ["America/Santiago", "Europe/Berlin", "GMT-07:00"]) {
      results.push(await readAll(await open(), opts(sheet(rows, { timeZone }))));
    }
    for (const result of results) {
      expect(result.columns).toEqual(["visto:datetime"]);
      expect(result.rows).toEqual([
        ["2031-03-04T08:15:30"],
        ["2031-03-04T00:00:00"],
        ["2031-10-26T23:59:59.5"],
      ]);
    }
  });

  it("una hora es time", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["abre"],
      [{ time: "08:15:30" }],
      [{ time: "18:00:00" }],
      [{ time: "00:00:00" }],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["abre:time"]);
    expect(result.rows).toEqual([["08:15:30"], ["18:00:00"], ["00:00:00"]]);
  });

  it("una fecha con hora en una celda con formato de fecha no pierde la hora: llega como datetime", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["cuando"],
      [{ serial: 47_911.5, format: "DATE" }],
      [{ serial: 47_912.25, format: "DATE" }],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["cuando:datetime"]);
    expect(result.rows).toEqual([["2031-03-04T12:00:00"], ["2031-03-05T06:00:00"]]);
  });

  it("una duración pasa de un día: llega como texto, como siempre llegó", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["horas"],
      [{ serial: 1.5, format: "TIME" }],
      [{ serial: 0.5, format: "TIME" }],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["horas:text"]);
    expect(result.rows).toEqual([["36:00:00"], ["12:00:00"]]);
  });

  it("un día fuera de los años 1 a 9999 llega como el número, sin perder el valor", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([["raro"], [{ serial: 5_000_000, format: "DATE" }]]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["raro:integer"]);
    expect(result.rows).toEqual([[5_000_000]]);
  });

  it("un número con formato de moneda, de porcentaje o científico sigue siendo un número", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([
      ["monto", "tasa", "grande"],
      [
        { serial: 1234.5, format: "CURRENCY" },
        { serial: 0.25, format: "PERCENT" },
        { serial: 1500, format: "SCIENTIFIC" },
      ],
      [
        { serial: 10, format: "CURRENCY" },
        { serial: 0.5, format: "PERCENT" },
        { serial: 2500, format: "SCIENTIFIC" },
      ],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["monto:decimal", "tasa:decimal", "grande:integer"]);
    expect(result.rows).toEqual([
      ["1234.5", "0.25", 1500],
      ["10", "0.5", 2500],
    ]);
  });

  it("el encabezado que es una fecha da su nombre en ISO, en cualquier idioma", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet(
      [
        [{ date: "2031-03-04" }, "total"],
        [1, 2],
      ],
      { locale: "de_DE" },
    );
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["2031-03-04:integer", "total:integer"]);
  });
});

// ── Columnas mezcladas ─────────────────────────────────────────────────────────────────

describe("una columna que mezcla fechas con otra cosa es texto", () => {
  it("fechas y texto: texto, y la fecha llega en ISO sin importar el idioma", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([["entrega"], [{ date: "2031-03-04" }], ["sin fecha"]], { locale: "es_ES" });
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["entrega:text"]);
    expect(result.rows).toEqual([["2031-03-04"], ["sin fecha"]]);
  });

  it("fechas y números: texto", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([["x"], [{ date: "2031-03-04" }], [12.5]]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["x:text"]);
    expect(result.rows).toEqual([["2031-03-04"], ["12.5"]]);
  });

  it("fechas y fechas con hora: texto", async () => {
    const { open, sheet, opts } = await rig();
    const hoja = sheet([["x"], [{ date: "2031-03-04" }], [{ datetime: "2031-03-04T10:00:00" }]]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["x:text"]);
    expect(result.rows).toEqual([["2031-03-04"], ["2031-03-04T10:00:00"]]);
  });

  it("un número en la fila 5.000 con otro formato se lee por su celda, no por una muestra de las primeras filas", async () => {
    const { open, sheet, opts } = await rig();
    const rows: SimCell[][] = [["dia"]];
    for (let at = 0; at < 5000; at += 1) rows.push([{ serial: 47_911 + at, format: "DATE" }]);
    // Abajo, un número sin formato de fecha en la misma columna.
    rows.push([12]);
    const result = await readAll(await open(), opts(sheet(rows)));
    expect(result.columns).toEqual(["dia:text"]);
    expect(result.rows.at(0)).toEqual(["2031-03-04"]);
    expect(result.rows.at(-1)).toEqual(["12"]);
    // Y al revés: una fecha abajo en una columna de números la deja como texto.
    const down: SimCell[][] = [["n"]];
    for (let at = 0; at < 5000; at += 1) down.push([at + 1]);
    down.push([{ date: "2031-03-04" }]);
    const reversed = await readAll(await open(), opts(sheet(down)));
    expect(reversed.columns).toEqual(["n:text"]);
    expect(reversed.rows.at(-1)).toEqual(["2031-03-04"]);
  });
});

// ── Cuántos pedidos ────────────────────────────────────────────────────────────────────

const paramsOf = (request: { target: string }) =>
  new URL(request.target, "http://x.invalid").searchParams;
/** Un pedido de celdas: el `spreadsheets.get` que pide datos de la cuadrícula. */
const isCells = (request: { target: string }) =>
  request.target.includes("ranges=") && (paramsOf(request).get("fields") ?? "").includes("data(");
/** Un pedido del tamaño de la cuadrícula: el `spreadsheets.get` que no pide celdas. */
const isSize = (request: { target: string }) =>
  request.target.includes("ranges=") && !isCells(request);

/** Los rangos que pidió cada pedido de celdas, en orden. */
function cellRanges(service: SimulatedSheets): string[][] {
  return service.log.filter(isCells).map((request) => paramsOf(request).getAll("ranges"));
}

/** Los pedidos a la API de planillas de una lectura, en orden: `tamaño`, `valores` o `celdas`. */
function sequence(service: SimulatedSheets): string[] {
  return service.log
    .filter((request) => request.target.startsWith("/v4/"))
    .map((request) =>
      request.target.includes("/values/") ? "valores" : isCells(request) ? "celdas" : "tamaño",
    );
}

describe("cuántos pedidos hace una lectura", () => {
  it("una hoja sin ningún número pide el tamaño de la cuadrícula y los valores, y ninguna celda", async () => {
    const { open, sheet, opts, service } = await rig();
    const hoja = sheet([
      ["nombre", "ok"],
      ["Ana", true],
      ["Beto", false],
    ]);
    await readAll(await open(), opts(hoja));
    expect(asked(service)).toEqual({ values: 1, formats: 0 });
    expect(sequence(service)).toEqual(["tamaño", "valores"]);
  });

  it("con números y sin ningún formato de fecha: el tamaño, los valores y las celdas", async () => {
    const { open, sheet, opts, service } = await rig();
    const hoja = sheet([
      ["id", "monto"],
      [1, { serial: 10.5, format: "CURRENCY" }],
      [2, 20],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(asked(service)).toEqual({ values: 1, formats: 1 });
    expect(result.rows).toEqual([
      [1, "10.5"],
      [2, "20"],
    ]);
  });

  it("con fechas, lo mismo: el tamaño, los valores y las celdas, sin otra lectura de valores", async () => {
    const { open, sheet, opts, service } = await rig();
    const hoja = sheet([
      ["id", "fecha"],
      [1, { date: "2031-03-04" }],
    ]);
    await readAll(await open(), opts(hoja));
    expect(asked(service)).toEqual({ values: 1, formats: 1 });
    // El tamaño va antes que los valores: así ata también esa lectura.
    expect(sequence(service)).toEqual(["tamaño", "valores", "celdas"]);
  });

  it("el tamaño de la cuadrícula se pide solo, de la hoja y el rango que se leen, sin sangría", async () => {
    const { open, sheet, opts, service } = await rig();
    const hoja = sheet([
      ["id", "fecha"],
      [1, { date: "2031-03-04" }],
    ]);
    await readAll(await open(), opts(hoja, { range: "A1:B2" }));
    const sizes = service.log.filter(isSize);
    expect(sizes).toHaveLength(1);
    expect(sizes[0]?.method).toBe("GET");
    expect(Object.fromEntries(paramsOf(sizes[0] ?? { target: "" }))).toEqual({
      ranges: "'Pedidos'!A1:B2",
      fields: "sheets(properties(gridProperties(rowCount,columnCount)))",
      prettyPrint: "false",
    });
  });

  it("celdas con formato de fecha que no guardan un número (vacías o con texto) no cambian nada", async () => {
    const { open, sheet, opts, service } = await rig();
    // La columna `fecha` ya tiene formato de fecha, pero no guarda ninguna; `id` trae números.
    const hoja = sheet([
      ["id", "fecha"],
      [1, "pendiente"],
      [2, { empty: "DATE" }],
      [3, { empty: "DATE" }],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(asked(service)).toEqual({ values: 1, formats: 1 });
    expect(result.columns).toEqual(["id:integer", "fecha:text"]);
    expect(result.rows).toEqual([
      [1, "pendiente"],
      [2, null],
      [3, null],
    ]);
    // Y la columna sin números ni se pide.
    expect(cellRanges(service)).toEqual([["'Pedidos'!A1:A4"]]);
  });

  it("las celdas se piden aunque la persona haya corregido todos los tipos", async () => {
    const { open, sheet, opts, service } = await rig();
    const hoja = sheet([["fecha"], [{ date: "2031-03-04" }]]);
    const result = await readAll(await open(), opts(hoja), { typeOverrides: { fecha: "date" } });
    expect(service.stats.gridReads).toBe(1);
    expect(result.rows).toEqual([["2031-03-04"]]);
  });

  it("las celdas se piden solo del rectángulo que llegó, empezando en la esquina del rango", async () => {
    const { open, sheet, opts, service } = await rig();
    const hoja = sheet([
      ["x", "x", "x", "x"],
      ["x", "x", "x", "x"],
      ["x", "x", "id", "fecha"],
      ["x", "x", 1, { date: "2031-03-04" }],
      ["x", "x", 2, { date: "2031-03-05" }],
    ]);
    const result = await readAll(await open(), opts(hoja, { range: "C3:F5" }));
    expect(result.columns).toEqual(["id:integer", "fecha:date"]);
    expect(result.rows).toEqual([
      [1, "2031-03-04"],
      [2, "2031-03-05"],
    ]);
    // Tres filas y las dos columnas que llegaron (la fila más ancha), desde C3.
    expect(cellRanges(service)).toEqual([["'Pedidos'!C3:D5"]]);
  });

  it("las celdas se piden solo de las columnas que traen algún número, un rango por tramo", async () => {
    const { open, sheet, opts, service } = await rig();
    const hoja = sheet([
      ["id", "cliente", "nota", "monto", "fecha", "region"],
      [1, "Ana", "primera", 10.5, { date: "2031-03-04" }, "norte"],
      [2, "Beto", null, 20, { date: "2031-03-05" }, "sur"],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual([
      "id:integer",
      "cliente:text",
      "nota:text",
      "monto:decimal",
      "fecha:date",
      "region:text",
    ]);
    expect(result.rows).toEqual([
      [1, "Ana", "primera", "10.5", "2031-03-04", "norte"],
      [2, "Beto", null, "20", "2031-03-05", "sur"],
    ]);
    // `id` por un lado, `monto` y `fecha` juntas por otro; las de texto no se piden.
    expect(cellRanges(service)).toEqual([["'Pedidos'!A1:A3", "'Pedidos'!D1:E3"]]);
    expect(asked(service)).toEqual({ values: 1, formats: 1 });
  });

  it("con muchos tramos de columnas se juntan los más cercanos: el pedido no crece sin tope", async () => {
    const { open, sheet, opts, service } = await rig();
    // Sesenta columnas: número, texto, número, texto…
    const header: SimCell[] = [];
    const row: SimCell[] = [];
    for (let at = 0; at < 60; at += 1) {
      header.push(`c${at}`);
      row.push(at % 2 === 0 ? { serial: 47_911 + at, format: "DATE" } : `t${at}`);
    }
    const result = await readAll(await open(), opts(sheet([header, row])));
    const ranges = cellRanges(service);
    expect(ranges).toHaveLength(1);
    expect(ranges[0]?.length).toBeLessThanOrEqual(12);
    // Todas las columnas con número quedaron dentro de algún rango: todas llegan como fecha.
    expect(result.columns.filter((column) => column.endsWith(":date"))).toHaveLength(30);
    expect(result.rows[0]?.[0]).toBe("2031-03-04");
    expect(result.rows[0]?.[58]).toBe("2031-05-01");
  });

  it.each(["D5:C3", "c5:d3", "D3:C5"])(
    "un rango escrito al revés (%s) se pide ordenado: las celdas son las mismas que llegaron",
    async (range) => {
      const { open, sheet, opts, service } = await rig();
      const hoja = sheet([
        ["x", "x", "x", "x"],
        ["x", "x", "x", "x"],
        ["x", "x", "id", "fecha"],
        ["x", "x", 1, { date: "2031-03-04" }],
        ["x", "x", 2, { date: "2031-03-05" }],
      ]);
      const result = await readAll(await open(), opts(hoja, { range }));
      expect(result.columns).toEqual(["id:integer", "fecha:date"]);
      expect(result.rows).toEqual([
        [1, "2031-03-04"],
        [2, "2031-03-05"],
      ]);
      // Valores y celdas se piden de las mismas celdas, desde la esquina de arriba a la izquierda.
      const values = service.log.filter((request) => request.target.includes("/values/"));
      expect(values).toHaveLength(1);
      expect(values[0]?.target).toContain(`/values/${encodeURIComponent("'Pedidos'!C3:D5")}?`);
      expect(cellRanges(service)).toEqual([["'Pedidos'!C3:D5"]]);
    },
  );

  it.each(["C:D5", "C0:D5", "0:5"])(
    "un rango que no se puede ubicar (%s) se rechaza sin pedir nada al proveedor",
    async (range) => {
      const { open, sheet, opts, service } = await rig();
      const hoja = sheet([
        ["id", "fecha"],
        [1, { date: "2031-03-04" }],
      ]);
      const session = await open();
      const error = await failure(() => readAll(session, opts(hoja, { range })));
      expect(sourceErrorClass(error)).toBe("configuration");
      expect(asked(service)).toEqual({ values: 0, formats: 0 });
    },
  );

  it("de cada celda pide solo su valor y el tipo de su formato, sin sangría, con el permiso de lectura y sin escribir", async () => {
    const { open, sheet, opts, service } = await rig();
    const hoja = sheet([["fecha"], [{ date: "2031-03-04" }]]);
    await readAll(await open(), opts(hoja));
    const grid = service.log.find(isCells);
    const params = paramsOf(grid ?? { target: "" });
    expect(grid?.method).toBe("GET");
    expect(params.get("fields")).toBe(
      "sheets(properties(gridProperties(rowCount,columnCount))," +
        "data(startRow,startColumn,rowData(values(" +
        "effectiveValue(numberValue,stringValue,boolValue,errorValue/type)," +
        "effectiveFormat/numberFormat/type))))",
    );
    expect(params.get("prettyPrint")).toBe("false");
    expect(params.has("includeGridData")).toBe(false);
    const values = service.log.find((request) => request.target.includes("/values/"));
    expect(new URL(values?.target ?? "", "http://x.invalid").searchParams.get("prettyPrint")).toBe(
      "false",
    );
    expect(new Set(service.stats.scopes)).toEqual(new Set([SIM_READ_ONLY_SCOPE]));
    expect(service.stats.writes).toBe(0);
  });
});

// ── La planilla cambia mientras se lee ─────────────────────────────────────────────────

describe("una planilla que cambia entre los pedidos", () => {
  const rowsOf = (): SimCell[][] => [
    ["id", "fecha"],
    [1, { date: "2031-03-04" }],
    [2, { date: "2031-03-05" }],
  ];
  const changed = <Line extends { readonly msg: string }>(logs: {
    readonly logged: readonly Line[];
  }) => logs.logged.filter((line) => line.msg.includes("changed while it was read"));

  it("una celda que cambia una sola vez: el segundo intento carga bien, con lo nuevo", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const hoja = sheet(rowsOf());
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    let grids = 0;
    service.beforeRead = (kind) => {
      if (kind !== "grid") return;
      grids += 1;
      // Cambia justo antes de que el primer intento pida las celdas.
      if (grids === 1) target.rows[1] = [10, { date: "2031-03-04" }];
    };
    const result = await readAll(await open(), opts(hoja));
    expect(result.rows).toEqual([
      [10, "2031-03-04"],
      [2, "2031-03-05"],
    ]);
    // Primer intento: valores y celdas, que no coinciden. Segundo: lo mismo, y coinciden.
    expect(asked(service)).toEqual({ values: 2, formats: 2 });
    expect(changed(logs)).toHaveLength(1);
    expect(changed(logs)[0]?.level).toBe("warn");
  });

  it("una fila insertada entre los valores y las celdas no deja leer un número como fecha", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const hoja = sheet(rowsOf());
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    let grids = 0;
    service.beforeRead = (kind) => {
      if (kind !== "grid") return;
      grids += 1;
      // Alguien inserta una fila de números arriba justo antes de que se pidan las celdas.
      if (grids === 1) target.rows.splice(1, 0, [99, 47_000]);
    };
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["id:integer", "fecha:text"]);
    // El 47000 es un número sin formato de fecha: nunca se vuelve una fecha por correr las filas.
    expect(result.rows).toEqual([
      [99, "47000"],
      [1, "2031-03-04"],
      [2, "2031-03-05"],
    ]);
    expect(changed(logs)).toHaveLength(1);
  });

  it("un cambio que se deshace (una fila borrada y repuesta) no deja un valor con el formato de otro", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const hoja = sheet([
      ["id", "x"],
      [7, 500],
      [1, { date: "2031-03-04" }],
      [2, { date: "2031-03-05" }],
    ]);
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    let removed: SimCell[] | undefined;
    service.beforeRead = (kind) => {
      // Se borra antes de cada pedido de celdas y se repone antes de cada lectura de valores:
      // dos lecturas de valores seguidas verían siempre lo mismo.
      if (kind === "grid" && removed === undefined) removed = target.rows.splice(1, 1)[0];
      if (kind === "values" && removed !== undefined) {
        target.rows.splice(1, 0, removed);
        removed = undefined;
      }
    };
    const error = await failure(async () => readAll(await open(), opts(hoja)));
    // Cada intento ve las celdas corridas: nunca sale el 500 como 1901-05-14, sale un error.
    expect(sourceErrorClass(error)).toBe("unavailable");
    expect(asked(service)).toEqual({ values: 3, formats: 3 });
    expect(changed(logs)).toHaveLength(3);
    // Y cuando el cambio deja de pasar, carga lo que la hoja tiene.
    service.beforeRead = null;
    if (removed !== undefined) target.rows.splice(1, 0, removed);
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["id:integer", "x:text"]);
    expect(result.rows).toEqual([
      [7, "500"],
      [1, "2031-03-04"],
      [2, "2031-03-05"],
    ]);
  });

  it("una columna insertada a la izquierda antes de las celdas no deja una fecha como su número", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const hoja = sheet([
      ["cliente", "fecha"],
      ["Ana", { date: "2031-03-04" }],
      ["Beto", { date: "2031-03-05" }],
    ]);
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    let grids = 0;
    service.beforeRead = (kind) => {
      if (kind !== "grid") return;
      grids += 1;
      if (grids === 1) for (const row of target.rows) row.unshift("nuevo");
    };
    for (const type of [undefined, "text"] as const) {
      grids = 0;
      target.rows.splice(
        0,
        target.rows.length,
        ["cliente", "fecha"],
        ["Ana", { date: "2031-03-04" }],
        ["Beto", { date: "2031-03-05" }],
      );
      const result = await readAll(
        await open(),
        opts(hoja),
        type === undefined ? {} : { typeOverrides: { fecha: type } },
      );
      // El primer intento se descarta y el segundo lee la hoja con su columna nueva: la fecha
      // llega como fecha (o como su texto ISO si la columna se guardó como texto), nunca 47911.
      expect(result.columns).toEqual([
        "nuevo:text",
        "cliente:text",
        type === undefined ? "fecha:date" : "fecha:text",
      ]);
      expect(result.rows).toEqual([
        ["nuevo", "Ana", "2031-03-04"],
        ["nuevo", "Beto", "2031-03-05"],
      ]);
    }
    expect(changed(logs)).toHaveLength(2);
  });

  it("una fila insertada arriba, con la única fecha en la última fila, tampoco", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const hoja = sheet([
      ["n", "cuando"],
      [1, "pendiente"],
      [2, { date: "2031-03-05" }],
    ]);
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    let grids = 0;
    service.beforeRead = (kind) => {
      if (kind !== "grid") return;
      grids += 1;
      if (grids === 1) target.rows.splice(1, 0, ["x", "y"]);
    };
    const result = await readAll(await open(), opts(hoja));
    expect(result.rows).toEqual([
      ["x", "y"],
      ["1", "pendiente"],
      ["2", "2031-03-05"],
    ]);
    expect(changed(logs)).toHaveLength(1);
  });

  it("cualquier celda del pedido cuenta: un texto o una casilla que cambia también se detecta", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const base = (): SimCell[][] => [
      ["dato", "listo"],
      [1, true],
      ["sin dato", 2],
      [{ date: "2031-03-04" }, false],
      [null, 5],
    ];
    const hoja = sheet(base());
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    const changes: (() => void)[] = [
      () => {
        target.rows[2] = ["otro texto", 2];
      },
      () => {
        target.rows[1] = [1, false];
      },
      () => {
        target.rows[2] = [null, 2];
      },
      // Una celda vacía que se llena: con un número, un texto, una casilla o un error.
      () => {
        target.rows[4] = [7, 5];
      },
      () => {
        target.rows[4] = ["ahora sí", 5];
      },
      () => {
        target.rows[4] = [false, 5];
      },
      () => {
        target.rows[4] = [{ error: "N_A", message: "No hay dato." }, 5];
      },
    ];
    for (const [index, change] of changes.entries()) {
      target.rows.splice(0, target.rows.length, ...base());
      let grids = 0;
      service.beforeRead = (kind) => {
        if (kind !== "grid") return;
        grids += 1;
        if (grids === 1) change();
      };
      await readAll(await open(), opts(hoja));
      expect(changed(logs), `cambio ${index + 1}`).toHaveLength(index + 1);
    }
  });

  it("si solo cambia el formato (de número a fecha), la celda sale por el formato que tenía al pedirla", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const hoja = sheet([["n"], [47_911], [47_912]]);
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    service.beforeRead = (kind) => {
      if (kind !== "grid") return;
      target.rows[1] = [{ serial: 47_911, format: "DATE" }];
      target.rows[2] = [{ serial: 47_912, format: "DATE" }];
    };
    const result = await readAll(await open(), opts(hoja));
    // Ningún valor cambió: no hay nada que repetir, y lo que sale es la hoja de ese momento.
    expect(result.columns).toEqual(["n:date"]);
    expect(result.rows).toEqual([["2031-03-04"], ["2031-03-05"]]);
    expect(changed(logs)).toHaveLength(0);
    expect(asked(service)).toEqual({ values: 1, formats: 1 });
  });

  it("una celda que cambia en cada lectura: tres intentos y después unavailable, sin valores en el registro", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const hoja = sheet(rowsOf());
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    let count = 0;
    service.beforeRead = (kind) => {
      if (kind !== "grid") return;
      count += 1;
      target.rows[1] = [1000 + count, { date: "2031-03-04" }];
    };
    const error = await failure(async () => readAll(await open(), opts(hoja)));
    expect(sourceErrorClass(error)).toBe("unavailable");
    expect(MAX_READ_ATTEMPTS).toBe(3);
    expect(asked(service)).toEqual({ values: 3, formats: 3 });
    const noted = changed(logs);
    expect(noted).toHaveLength(3);
    // Dice en qué celda se notó (fila y columna de lo leído) y qué clase de valor había de cada
    // lado: nada más.
    const where = { changed: "cell", row: 2, column: 1, read: "number", answered: "number" };
    expect(noted.map((line) => line.fields)).toEqual([
      { attempt: 1, ...where },
      { attempt: 2, ...where },
      { attempt: 3, ...where },
    ]);
    // El registro dice qué pasó, nunca los valores de la planilla.
    expect(JSON.stringify([logs.logged, toMessage(error)])).not.toMatch(/100\d|2031/);
  });

  it("un error de fórmula se compara por lo que es, y llega como el texto de la lectura de valores", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const hoja = sheet([
      ["id", "razon"],
      [1, { serial: 0.5, format: "PERCENT" }],
      [2, { error: "DIVIDE_BY_ZERO", message: "Function DIVIDE parameter 2 cannot be zero." }],
    ]);
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["id:integer", "razon:text"]);
    expect(result.rows).toEqual([
      [1, "0.5"],
      [2, "#DIV/0! (Function DIVIDE parameter 2 cannot be zero.)"],
    ]);
    expect(changed(logs)).toHaveLength(0);
    // Pero un error donde la lectura trajo un número, o al revés, sí es un cambio.
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    let grids = 0;
    service.beforeRead = (kind) => {
      if (kind !== "grid") return;
      grids += 1;
      if (grids === 1) target.rows[1] = [1, { error: "N_A", message: "No hay dato." }];
    };
    const again = await readAll(await open(), opts(hoja));
    expect(again.rows[0]).toEqual([1, "#N/A (No hay dato.)"]);
    expect(changed(logs)).toHaveLength(1);
    // El registro dice qué clase de valor había de cada lado, nunca el valor ni el mensaje.
    expect(changed(logs)[0]?.fields).toEqual({
      attempt: 1,
      changed: "cell",
      row: 2,
      column: 2,
      read: "number",
      answered: "error",
    });
    expect(JSON.stringify(logs.logged)).not.toContain("No hay dato");
  });
});

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── El presupuesto de bytes y el tope de una respuesta ─────────────────────────────────

/** La hoja de pedidos corriente del ADR 0128: 10 columnas, cuatro de ellas fechas o con formato. */
function ordinary(count: number): SimCell[][] {
  const rows: SimCell[][] = [
    ["id", "cliente", "monto", "tasa", "pagado", "fecha", "entrega", "visto", "nota", "codigo"],
  ];
  for (let at = 0; at < count; at += 1) {
    rows.push([
      at + 1,
      `Cliente ${at % 97}`,
      { serial: 100.5 + at, format: "CURRENCY" },
      { serial: 0.25, format: "PERCENT" },
      at % 2 === 0,
      { serial: 47_911 + (at % 365), format: "DATE" },
      { serial: 47_950 + (at % 365), format: "DATE" },
      { serial: 47_911.5 + at, format: "DATE_TIME" },
      at % 5 === 0 ? "pendiente" : null,
      `C-${at}`,
    ]);
  }
  return rows;
}

describe("lo que pesa el pedido de celdas", () => {
  it("lo leído suma los valores y las celdas; un byte menos de presupuesto es limit_exceeded", async () => {
    const { open, sheet, opts, service } = await rig();
    const rows: SimCell[][] = [["id", "fecha"]];
    for (let at = 0; at < 50; at += 1) rows.push([at, { serial: 47_911 + at, format: "DATE" }]);
    const hoja = sheet(rows);
    const session = await open();
    const all = await readAll(session, opts(hoja));
    expect(all.bytesRead).toBe(
      service.responseBytes.sizes + service.responseBytes.values + service.responseBytes.formats,
    );
    expect(service.responseBytes.formats).toBeGreaterThan(0);
    const exact = await readAll(session, opts(hoja), { limits: { maxBytesRead: all.bytesRead } });
    expect(exact.rows).toHaveLength(50);
    const error = await failure(() =>
      readAll(session, opts(hoja), { limits: { maxBytesRead: all.bytesRead - 1 } }),
    );
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
  });

  it("sin sangría pesa menos de la mitad: el proveedor la pone si no se le pide que no", async () => {
    const { service, sheet, open, opts } = await rig();
    const hoja = sheet(ordinary(200));
    // La ficha de una lectura del conector sirve para pedir lo mismo a mano, con y sin sangría.
    await readAll(await open(), opts(hoja));
    const authorization = String(
      service.log.find((request) => request.target.includes("/values/"))?.headers.authorization,
    );
    const weigh = async (path: string) => {
      const response = await fetch(`${service.apiUrl}${path}`, { headers: { authorization } });
      expect(response.status).toBe(200);
      return (await response.arrayBuffer()).byteLength;
    };
    const values = `/v4/spreadsheets/${hoja.id}/values/${encodeURIComponent("'Pedidos'")}?valueRenderOption=UNFORMATTED_VALUE`;
    const cells = `/v4/spreadsheets/${hoja.id}?ranges=${encodeURIComponent("'Pedidos'!A1:J201")}&fields=${encodeURIComponent("sheets(data(rowData(values(effectiveValue,effectiveFormat/numberFormat/type))))")}`;
    expect(await weigh(`${values}&prettyPrint=false`)).toBeLessThan((await weigh(values)) / 2);
    expect(await weigh(`${cells}&prettyPrint=false`)).toBeLessThan((await weigh(cells)) / 2);
  });

  it("el peso de las celdas, contra el de los valores, es del mismo orden (ADR 0128)", async () => {
    const { service, open, sheet, opts } = await rig();
    const result = await readAll(await open(), opts(sheet(ordinary(2000))));
    const sizes = service.responseBytes;
    expect(result.bytesRead).toBe(sizes.sizes + sizes.values + sizes.formats);
    // Las celdas de las columnas con número pesan varias veces lo que los valores de la hoja: si
    // se pidiera más que el valor y el tipo de formato, o todas las columnas, esto se dispararía.
    const ratio = sizes.formats / sizes.values;
    expect(ratio).toBeGreaterThan(4);
    expect(ratio).toBeLessThan(10);
  });

  it("una hoja cuyas celdas no caben en una respuesta se pide por trozos de filas, y carga entera", async () => {
    const { service, open, sheet, opts } = await rig();
    const count = 60_000;
    const result = await readAll(await open(), opts(sheet(ordinary(count))));
    expect(result.rows).toHaveLength(count);
    expect(result.columns).toContain("fecha:date");
    expect(result.rows.at(-1)?.slice(0, 2)).toEqual([count, `Cliente ${(count - 1) % 97}`]);
    expect(result.rows.at(-1)?.[5]).toBe("2031-07-21");
    // Las celdas pesan más que el tope de una respuesta: vinieron en más de un pedido.
    expect(service.responseBytes.formats).toBeGreaterThan(16 * 1024 * 1024);
    expect(service.stats.gridReads).toBeGreaterThan(1);
    expect(service.stats.reads).toBe(1);
    // Los trozos no se pisan ni dejan huecos: cada fila se pidió una vez.
    const spans = cellRanges(service).map((ranges) => {
      const match = /!A(\d+):A(\d+)$/.exec(ranges[0] ?? "");
      return [Number(match?.[1]), Number(match?.[2])] as const;
    });
    expect(spans[0]?.[0]).toBe(1);
    expect(spans.at(-1)?.[1]).toBe(count + 1);
    for (let at = 1; at < spans.length; at += 1) {
      expect(spans[at]?.[0]).toBe((spans[at - 1]?.[1] ?? 0) + 1);
    }
    // Y todo lo que pesaron cuenta.
    expect(result.bytesRead).toBe(
      service.responseBytes.sizes + service.responseBytes.values + service.responseBytes.formats,
    );
  }, 120_000);

  it("un cambio entre dos trozos se detecta y se lee todo de nuevo", async () => {
    const { service, open, sheet, opts, logs } = await rig();
    const count = 60_000;
    const hoja = sheet(ordinary(count));
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    let grids = 0;
    service.beforeRead = (kind) => {
      if (kind !== "grid") return;
      grids += 1;
      // Entre el primer trozo y el segundo alguien inserta una fila arriba: las filas de los
      // trozos que faltan quedan corridas.
      if (grids === 2) target.rows.splice(1, 0, [0, "Nuevo", 1, 1, true, 5, 6, 7, null, "C-x"]);
    };
    const result = await readAll(await open(), opts(hoja));
    expect(
      logs.logged.filter((line) => line.msg.includes("changed while it was read")),
    ).toHaveLength(1);
    expect(service.stats.reads).toBe(2);
    expect(result.rows).toHaveLength(count + 1);
    // La fila nueva trae números sin formato de fecha en las columnas de fecha: quedan mezcladas,
    // y cada celda sale como lo que es.
    expect(result.rows[0]?.[5]).toBe("5");
    expect(result.rows[1]?.[5]).toBe("2031-03-04");
  }, 120_000);

  it("si entre dos trozos solo cambia el formato de una columna, queda mezclada y cada celda sale como lo que era al pedirla", async () => {
    const { service, open, sheet, opts, logs } = await rig();
    const count = 60_000;
    const hoja = sheet(ordinary(count));
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    let grids = 0;
    service.beforeRead = (kind) => {
      if (kind !== "grid") return;
      grids += 1;
      // Después del primer trozo alguien le pone formato de fecha a toda la columna `id`: ningún
      // valor cambia.
      if (grids !== 2) return;
      for (let at = 1; at < target.rows.length; at += 1) {
        const row = target.rows[at];
        if (row !== undefined) row[0] = { serial: at, format: "DATE" };
      }
    };
    const result = await readAll(await open(), opts(hoja));
    // No hay nada que repetir: una sola lectura de valores y ningún aviso de cambio.
    expect(service.stats.reads).toBe(1);
    expect(logs.logged.filter((line) => line.msg.includes("changed"))).toHaveLength(0);
    // Las filas del primer trozo salen como el número que eran y las demás como la fecha que son:
    // la columna es texto, y cada celda trae el mismo texto que daría la hoja antes o después.
    expect(result.columns[0]).toBe("id:text");
    expect(result.rows[0]?.[0]).toBe("1");
    expect(result.rows.at(-1)?.[0]).toBe("2064-04-08");
    expect(result.rows).toHaveLength(count);
  }, 120_000);

  it("si un trozo pesa más de lo calculado y no cabe, se parte en dos y carga igual", async () => {
    const { service, open, sheet, opts } = await rig();
    // Las primeras filas casi no pesan; las de abajo, mucho: el segundo trozo, calculado por lo
    // que pesaron las primeras, no cabe en el tope de una respuesta.
    const rows: SimCell[][] = [["a", "b", "c", "d", "e", "f", "g", "h"]];
    for (let at = 0; at < 30_000; at += 1) rows.push([at]);
    for (let at = 0; at < 30_000; at += 1) {
      rows.push(Array.from({ length: 8 }, () => ({ serial: 47_911.5 + at, format: "DATE_TIME" })));
    }
    const result = await readAll(await open(), opts(sheet(rows)));
    expect(result.rows).toHaveLength(60_000);
    expect(result.rows.at(-1)?.[7]).toBe("2113-04-22T12:00:00");
    // Algún trozo se pidió dos veces desde la misma fila: la primera no cupo.
    const starts = cellRanges(service).map((ranges) => /!A(\d+):/.exec(ranges[0] ?? "")?.[1]);
    expect(new Set(starts).size).toBeLessThan(starts.length);
    // Lo que pesó el trozo que no cupo también cuenta en lo leído: hasta el tope, que es donde
    // se dejó de leer.
    const cap = 16 * 1024 * 1024;
    const over = service.responseBytes.cells.filter((bytes) => bytes > cap);
    const within = service.responseBytes.cells.filter((bytes) => bytes <= cap);
    expect(over.length).toBeGreaterThan(0);
    expect(result.bytesRead).toBe(
      service.responseBytes.sizes +
        service.responseBytes.values +
        within.reduce((sum, bytes) => sum + bytes, 0) +
        over.length * cap,
    );
  }, 120_000);
});

// ── Lo que el proveedor puede contestar mal ────────────────────────────────────────────

describe("respuestas de celdas que no son lo que se pidió", () => {
  const dated = (): SimCell[][] => [["fecha"], [{ date: "2031-03-04" }]];
  const header = { values: [{ effectiveValue: { stringValue: "fecha" } }] };
  const date = {
    values: [
      {
        effectiveValue: { numberValue: 47_911 },
        effectiveFormat: { numberFormat: { type: "DATE" } },
      },
    ],
  };
  /** La hoja de `dated()` mide dos filas por una columna. */
  const size = { gridProperties: { rowCount: 2, columnCount: 1 } };
  /** Una respuesta con la hoja pedida, su tamaño y los bloques que se digan. */
  const answer = (data: unknown) => ({ sheets: [{ properties: size, data }] });
  /** Fuerza la respuesta del pedido de celdas, y deja el del tamaño como es. */
  const forceCells = (service: SimulatedSheets, id: string, status: number, body: unknown) => {
    service.intercept = ({ path, query }) =>
      path === `/v4/spreadsheets/${id}` && (query.get("fields") ?? "").includes("data(")
        ? { status, body }
        : undefined;
  };

  it.each([
    ["un bloque que empieza en otra fila", answer([{ startRow: 5, rowData: [] }])],
    ["un bloque que empieza en otra columna", answer([{ startColumn: 2 }])],
    ["dos bloques donde se pidió uno", answer([{ rowData: [header, date] }, { startRow: 9 }])],
    ["dos bloques en la misma esquina", answer([{ rowData: [] }, { rowData: [] }])],
    ["ningún bloque", { sheets: [{ properties: size }] }],
    ["ninguna hoja", { sheets: [] }],
    ["una respuesta sin nada", {}],
    [
      "dos hojas donde se pidió una",
      { sheets: [{ properties: size, data: [{ rowData: [header, date] }] }, { properties: size }] },
    ],
    ["la hoja sin su tamaño", { sheets: [{ data: [{ rowData: [header, date] }] }] }],
    [
      "un tamaño que no es un número",
      {
        sheets: [
          {
            properties: { gridProperties: { rowCount: "2", columnCount: 1 } },
            data: [{ rowData: [header, date] }],
          },
        ],
      },
    ],
    ["más filas que las pedidas", answer([{ rowData: [header, date, date] }])],
    [
      "más celdas que las pedidas",
      answer([{ rowData: [header, { values: [...date.values, {}] }] }]),
    ],
    ["una esquina que no es un número", answer([{ startRow: "0" }])],
    ["algo que no es una lista de hojas", { sheets: "no" }],
    ["bloques que no son una lista", { sheets: [{ properties: size, data: "no" }] }],
    ["filas que no son una lista", answer([{ rowData: "no" }])],
    ["una fila que no es un objeto", answer([{ rowData: [header, 7] }])],
    ["una celda que no es un objeto", answer([{ rowData: [{ values: [7] }] }])],
    [
      "un valor que no es un objeto",
      answer([{ rowData: [{ values: [{ effectiveValue: "fecha" }] }] }]),
    ],
    ["una respuesta que no es un objeto", [1, 2]],
  ] as const)("%s es unavailable, nunca una fecha mal puesta", async (_name, body) => {
    const { open, sheet, opts, service, logs } = await rig();
    const hoja = sheet(dated());
    forceCells(service, hoja.id, 200, body);
    const error = await failure(async () => readAll(await open(), opts(hoja)));
    expect(sourceErrorClass(error)).toBe("unavailable");
    // No es la planilla la que cambió: no se repite ni se anota como cambio.
    expect(logs.logged.filter((line) => line.msg.includes("changed"))).toHaveLength(0);
    expect(asked(service).values).toBe(1);
  });

  it.each([
    ["sin las celdas (un bloque vacío)", answer([{}])],
    ["con filas más cortas que los valores", answer([{ rowData: [header] }])],
    [
      "con el formato y sin el valor",
      answer([
        {
          rowData: [header, { values: [{ effectiveFormat: { numberFormat: { type: "DATE" } } }] }],
        },
      ]),
    ],
    [
      "con otro número",
      answer([
        {
          rowData: [
            header,
            {
              values: [
                {
                  effectiveValue: { numberValue: 47_912 },
                  effectiveFormat: { numberFormat: { type: "DATE" } },
                },
              ],
            },
          ],
        },
      ]),
    ],
    [
      "con el número como texto",
      answer([{ rowData: [header, { values: [{ effectiveValue: { stringValue: "47911" } }] }] }]),
    ],
    [
      "con otro tamaño de cuadrícula",
      {
        sheets: [
          {
            properties: { gridProperties: { rowCount: 3, columnCount: 1 } },
            data: [{ rowData: [header, date] }],
          },
        ],
      },
    ],
  ] as const)(
    "una respuesta %s no es la hoja de la lectura: se repite y termina en unavailable, nunca en un número suelto",
    async (_name, body) => {
      const { open, sheet, opts, service, logs } = await rig();
      const hoja = sheet(dated());
      forceCells(service, hoja.id, 200, body);
      const error = await failure(async () => readAll(await open(), opts(hoja)));
      expect(sourceErrorClass(error)).toBe("unavailable");
      expect(logs.logged.filter((line) => line.msg.includes("changed"))).toHaveLength(3);
    },
  );

  it("la respuesta que sí trae el tamaño y el valor de cada celda carga, con el formato que la acompaña", async () => {
    const { open, sheet, opts, service } = await rig();
    const hoja = sheet(dated());
    // La misma forma, escrita a mano: es lo que las de arriba cambian de a una cosa.
    forceCells(service, hoja.id, 200, answer([{ rowData: [header, date] }]));
    const result = await readAll(await open(), opts(hoja));
    expect(result.columns).toEqual(["fecha:date"]);
    expect(result.rows).toEqual([["2031-03-04"]]);
  });

  it.each([
    ["no trae el tamaño de la cuadrícula", { sheets: [{ properties: { title: "Pedidos" } }] }],
    ["no trae la hoja", {}],
    ["trae dos hojas", { sheets: [{ properties: size }, { properties: size }] }],
    [
      "trae un tamaño que no es un número",
      { sheets: [{ properties: { gridProperties: { rowCount: 2.5, columnCount: 1 } } }] },
    ],
  ] as const)(
    "si el proveedor %s al pedirla sola, es unavailable y no se lee nada",
    async (_name, body) => {
      const { open, sheet, opts, service } = await rig();
      const hoja = sheet(dated());
      service.intercept = ({ path, query }) =>
        path === `/v4/spreadsheets/${hoja.id}` && !(query.get("fields") ?? "").includes("data(")
          ? { status: 200, body }
          : undefined;
      const error = await failure(async () => readAll(await open(), opts(hoja)));
      expect(sourceErrorClass(error)).toBe("unavailable");
      expect(asked(service)).toEqual({ values: 0, formats: 0 });
    },
  );

  it.each([
    [403, "permission"],
    [404, "configuration"],
    [500, "unavailable"],
  ] as const)("el proveedor responde %s al pedir las celdas", async (status, reason) => {
    const { open, sheet, opts, service } = await rig();
    const hoja = sheet(dated());
    forceCells(service, hoja.id, status, { error: { status: "X", message: "ya29.secreto" } });
    const error = await failure(async () => readAll(await open(), opts(hoja)));
    expect(sourceErrorClass(error)).toBe(reason);
    expect(toMessage(error)).not.toContain("ya29");
  });

  it.each([
    [403, "permission"],
    [404, "configuration"],
    [500, "unavailable"],
  ] as const)(
    "el proveedor responde %s al pedir el tamaño de la cuadrícula",
    async (status, reason) => {
      const { open, sheet, opts, service } = await rig();
      const hoja = sheet(dated());
      service.intercept = ({ path }) =>
        path === `/v4/spreadsheets/${hoja.id}`
          ? { status, body: { error: { status: "X", message: "ya29.secreto" } } }
          : undefined;
      const error = await failure(async () => readAll(await open(), opts(hoja)));
      expect(sourceErrorClass(error)).toBe(reason);
      expect(toMessage(error)).not.toContain("ya29");
      expect(asked(service)).toEqual({ values: 0, formats: 0 });
    },
  );
});

// ── El tamaño de la cuadrícula: filas idénticas que se corren ──────────────────────────

describe("filas idénticas en todo lo que se compara, con formatos distintos", () => {
  /**
   * Un bloque constante: todas las filas traen el mismo número en todas sus columnas, y solo
   * cambia el formato (las de `dated` son fechas, las demás números). Comparando valores, una fila
   * no se distingue de su vecina.
   */
  const constant = (count: number, width: number, dated: (at: number) => boolean): SimCell[][] =>
    Array.from({ length: count }, (_, at) =>
      Array.from(
        { length: width },
        (): SimCell => (dated(at) ? { serial: 47_911, format: "DATE" } : 47_911),
      ),
    );
  /** Cómo tiene que salir cada fila de la hoja: su fecha si es de fecha, su número si no. */
  const expected = (rows: readonly SimCell[][]): string[] =>
    rows.map((row) => (typeof row[0] === "number" ? "47911" : "2031-03-04"));
  const changed = <Line extends { readonly msg: string }>(logs: {
    readonly logged: readonly Line[];
  }) => logs.logged.filter((line) => line.msg.includes("changed while it was read"));

  it("una fila insertada entre la lectura de valores y el pedido de celdas se nota por el tamaño de la cuadrícula", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const hoja = sheet(constant(6, 2, (at) => at % 2 === 0));
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    let grids = 0;
    service.beforeRead = (kind) => {
      if (kind !== "grid") return;
      grids += 1;
      // Una fila igual a las demás, arriba: las celdas pedidas traen los mismos valores, corridos,
      // y la última fila de la lectura queda fuera del rectángulo.
      if (grids === 1) target.rows.splice(0, 0, [47_911, 47_911]);
    };
    const result = await readAll(await open(), opts(hoja, { header: false }));
    // Sin mirar el tamaño, las filas saldrían con el formato de su vecina y nadie lo notaría.
    expect(changed(logs)).toHaveLength(1);
    // El registro dice que fue el tamaño de la cuadrícula lo que cambió.
    expect(changed(logs)[0]?.fields).toEqual({ attempt: 1, changed: "size" });
    expect(sequence(service)).toEqual([
      "tamaño",
      "valores",
      "celdas",
      "tamaño",
      "valores",
      "celdas",
    ]);
    expect(result.rows.map((row) => row[0])).toEqual(expected(target.rows));
    expect(result.rows).toHaveLength(7);
  });

  it("una fila insertada entre el pedido del tamaño y la lectura de valores también se repite", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const hoja = sheet(constant(6, 2, (at) => at % 2 === 0));
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    let values = 0;
    service.beforeRead = (kind) => {
      if (kind !== "values") return;
      values += 1;
      if (values === 1) target.rows.splice(0, 0, [47_911, 47_911]);
    };
    const result = await readAll(await open(), opts(hoja, { header: false }));
    expect(changed(logs)).toHaveLength(1);
    expect(result.rows.map((row) => row[0])).toEqual(expected(target.rows));
  });

  it("una fila borrada o una columna insertada entre los pedidos también cambian el tamaño", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const edits: ((rows: SimCell[][]) => void)[] = [
      (rows) => {
        rows.splice(0, 1);
      },
      (rows) => {
        for (const row of rows) row.unshift(47_911);
      },
    ];
    for (const [index, edit] of edits.entries()) {
      const hoja = sheet(constant(6, 2, (at) => at % 2 === 0));
      const target = hoja.created.sheets[0];
      if (target === undefined) throw new Error("the sheet is missing");
      let grids = 0;
      service.beforeRead = (kind) => {
        if (kind !== "grid") return;
        grids += 1;
        if (grids === 1) edit(target.rows);
      };
      const result = await readAll(await open(), opts(hoja, { header: false }));
      expect(changed(logs), `cambio ${index + 1}`).toHaveLength(index + 1);
      // La última columna de cada fila sale como lo que es en la hoja.
      expect(result.rows.map((row) => row.at(-1))).toEqual(
        target.rows.map((row) => (typeof row.at(-1) === "number" ? "47911" : "2031-03-04")),
      );
    }
  });

  it("una fila insertada entre dos trozos, en un bloque constante, se nota por el tamaño de la cuadrícula", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    // 60.000 filas de ocho columnas: sus celdas no caben en una respuesta y van por trozos.
    const hoja = sheet(constant(60_000, 8, (at) => at % 2 === 0));
    const target = hoja.created.sheets[0];
    if (target === undefined) throw new Error("the sheet is missing");
    let grids = 0;
    service.beforeRead = (kind) => {
      if (kind !== "grid") return;
      grids += 1;
      // Después del primer trozo: las filas de los trozos que faltan quedan corridas, y son
      // idénticas a sus vecinas en todo lo que se compara.
      if (grids === 2)
        target.rows.splice(
          0,
          0,
          Array.from({ length: 8 }, () => 47_911),
        );
    };
    const result = await readAll(await open(), opts(hoja, { header: false }));
    expect(changed(logs)).toHaveLength(1);
    expect(service.stats.reads).toBe(2);
    expect(result.rows).toHaveLength(60_001);
    // Cada fila sale como lo que es en la hoja: sin el tamaño, las de abajo saldrían al revés.
    expect(result.rows.map((row) => row[0])).toEqual(expected(target.rows));
  }, 120_000);

  it("excepción con fecha: mover una fila entre dos trozos, en un bloque constante, no se nota (hoy sale repetida o falta)", async () => {
    const { open, sheet, opts, service, logs } = await rig();
    const count = 60_000;
    const dates = (rows: readonly (readonly unknown[])[]) =>
      rows.filter((row) => row[0] === "2031-03-04").length;
    // Una sola fila con formato de fecha, arriba; las demás, el mismo número sin formato.
    const moved = async (from: number, to: number) => {
      const hoja = sheet(constant(count, 8, (at) => at === from));
      const target = hoja.created.sheets[0];
      if (target === undefined) throw new Error("the sheet is missing");
      let grids = 0;
      service.beforeRead = (kind) => {
        if (kind !== "grid") return;
        grids += 1;
        // Después del primer trozo, la fila de fecha se mueve (cortar y pegar, u ordenar por una
        // columna de texto): la cuadrícula mide lo mismo y todos los valores son iguales.
        if (grids !== 2) return;
        const [row] = target.rows.splice(from, 1);
        if (row !== undefined) target.rows.splice(to, 0, row);
      };
      const result = await readAll(await open(), opts(hoja, { header: false }));
      expect(grids).toBeGreaterThan(2);
      return dates(result.rows);
    };
    // La hoja tiene siempre una sola fila de fecha. Hoy, si se mueve de lo ya pedido a lo que
    // falta, sale dos veces; si se mueve al revés, no sale. Cuando haya cómo saber que la planilla
    // cambió (un número de versión), las dos tienen que dar 1 y esta prueba cambia.
    expect(await moved(5, count - 5)).toBe(2);
    expect(await moved(count - 5, 5)).toBe(0);
    expect(changed(logs)).toHaveLength(0);
  }, 120_000);
});

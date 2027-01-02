/**
 * A model that answers with a summary instead of its detail (F5a task 7, ADR 0289), against a real
 * Postgres and with the reference data (made up). The yardstick is the same engine without summaries:
 * with them, each response has to be identical, warnings included. That the detail gives what the
 * count by hand gives is already tested by `model-engine.test.ts`.
 */
import { createPostgresConnector, POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createReaderAccount, type ReaderAccount } from "@mixto/connector-postgres/testing";
import type { ConnectorSession } from "@mixto/connectors";
import { createTestContext } from "@mixto/connectors/testing";
import type {
  AccessSubject,
  DataAccessPolicy,
  DatasetColumn,
  DatasetColumnType,
  DatasetSummaryColumn,
} from "@mixto/core";
import type { DataModel, DataModelAnswer } from "@mixto/core/data-model";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { compileQuery, executeQuery, parseTemplate, resolveParameters } from "@mixto/query";
import {
  answerModelQuestion,
  type ModelDataset,
  type ModelPlace,
  type ModelStatement,
  type ModelSummary,
} from "@mixto/query/model";
import { loadIntoPostgres } from "@mixto/reference-data";
import { type Run, runInMemory, SHORT_CONFIG } from "@mixto/reference-data/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildModel,
  type Config,
  columnsOf,
  idOf,
  must,
  random,
  SOURCES,
  type Source,
  uuidOf,
} from "./testing/model-fixture";
import { turnsOf } from "./turns";

const MODEL_ID = "11111111-1111-4111-8111-111111111111";
/** Where the copies are: the detail and its summaries, together. */
const COPIES = "copias";

let t: TestDatabase;
let session: ConnectorSession;
let reader: ReaderAccount;
let data: Run;
let statements: ModelStatement[] = [];
const inSession = turnsOf(1);

beforeAll(async () => {
  t = await createTestDatabase();
  reader = await createReaderAccount(t.url);
  data = await runInMemory(SHORT_CONFIG);
  await loadIntoPostgres(SHORT_CONFIG, { connectionString: t.url, schema: "ref" });
  const url = new URL(t.url);
  session = await createPostgresConnector().open(
    {
      host: "base",
      port: Number(url.port || 5432),
      database: url.pathname.slice(1),
      user: reader.user,
      password: reader.password,
      sslMode: "disable",
    },
    createTestContext({
      hosts: { base: url.hostname === "localhost" ? "127.0.0.1" : url.hostname },
    }),
  );
}, 180_000);

afterAll(async () => {
  await session?.close();
  await t?.drop();
  await reader?.drop();
});

// ── The datasets and their summaries ───────────────────────────────────────────────────

const NO_POLICY: DataAccessPolicy = { rows: [], columns: [] };

const CONTEXT = {
  user: { email: "a@b.test", groups: [] },
  workspace: { timezone: "UTC", weekStart: 1 },
  now: new Date("2026-10-01T00:00:00Z"),
};

function placeOf(text: string, location = COPIES): ModelPlace {
  return {
    location,
    saved: location === COPIES,
    dialect: POSTGRES_MANIFEST.dialect,
    compile: (firstParameter) =>
      compileQuery({
        template: parseTemplate(text, POSTGRES_MANIFEST.dialect),
        declarations: [],
        values: resolveParameters([], {}, CONTEXT),
        context: CONTEXT,
        dialect: POSTGRES_MANIFEST.dialect,
        firstParameter,
      }),
  };
}

const column = (name: string, type: DatasetColumnType): DatasetColumn => ({
  name,
  type,
  label: null,
  format: null,
  decimals: null,
  currency: null,
  unit: null,
  role: "dimension",
});

interface SummarySpec {
  readonly id: number;
  readonly of: Source;
  readonly sql: string;
  readonly columns: readonly DatasetColumn[];
  readonly rules: readonly DatasetSummaryColumn[];
  readonly rows?: number;
  readonly policy?: DataAccessPolicy;
  readonly location?: string;
}

type GroupColumn = Extract<DatasetSummaryColumn, { kind: "group" }>;
const group = (name: string, source = name, cut: GroupColumn["cut"] = null): GroupColumn => ({
  kind: "group",
  column: name,
  source,
  cut,
});

/** What each summary of the lines brings, besides what it groups by. */
const LINE_COUNTS: readonly DatasetSummaryColumn[] = [
  { kind: "sum", column: "importe", source: "importe_neto" },
  { kind: "sum", column: "unidades", source: "unidades" },
  { kind: "count", column: "n", source: null },
  { kind: "count", column: "n_importe", source: "importe_neto" },
  { kind: "max", column: "mayor", source: "importe_neto" },
];
const LINE_COUNT_COLUMNS = [
  column("importe", "decimal"),
  column("unidades", "integer"),
  column("n", "integer"),
  column("n_importe", "integer"),
  column("mayor", "decimal"),
];
const LINE_COUNT_SQL =
  "sum(importe_neto) as importe, sum(unidades) as unidades, count(*) as n, " +
  "count(importe_neto) as n_importe, max(importe_neto) as mayor";

const BY_DAY: SummarySpec = {
  id: 101,
  of: "venta_lineas",
  rows: 3,
  sql: `select fecha_negocio, tienda_id, marca_id, canal_id, ${LINE_COUNT_SQL} from ref.venta_lineas group by 1, 2, 3, 4`,
  columns: [
    column("fecha_negocio", "date"),
    column("tienda_id", "integer"),
    column("marca_id", "integer"),
    column("canal_id", "integer"),
    ...LINE_COUNT_COLUMNS,
  ],
  rules: [
    group("fecha_negocio"),
    group("tienda_id"),
    group("marca_id"),
    group("canal_id"),
    ...LINE_COUNTS,
  ],
};

const BY_MONTH: SummarySpec = {
  id: 102,
  of: "venta_lineas",
  rows: 2,
  sql: `select date_trunc('month', fecha_negocio)::date as mes, tienda_id, marca_id, ${LINE_COUNT_SQL} from ref.venta_lineas group by 1, 2, 3`,
  columns: [
    column("mes", "date"),
    column("tienda_id", "integer"),
    column("marca_id", "integer"),
    ...LINE_COUNT_COLUMNS,
  ],
  rules: [
    group("mes", "fecha_negocio", { grain: "month", zone: null }),
    group("tienda_id"),
    group("marca_id"),
    ...LINE_COUNTS,
  ],
};

/** Weeks that start on Monday and calendar-year quarters. */
const BY_WEEK: SummarySpec = {
  id: 103,
  of: "venta_lineas",
  rows: 1,
  sql: `select date_trunc('week', fecha_negocio)::date as semana, tienda_id, ${LINE_COUNT_SQL} from ref.venta_lineas group by 1, 2`,
  columns: [column("semana", "date"), column("tienda_id", "integer"), ...LINE_COUNT_COLUMNS],
  rules: [
    group("semana", "fecha_negocio", { grain: "week", weekStart: 1, zone: null }),
    group("tienda_id"),
    ...LINE_COUNTS,
  ],
};

const BY_QUARTER: SummarySpec = {
  id: 104,
  of: "venta_lineas",
  rows: 0,
  sql: `select date_trunc('quarter', fecha_negocio)::date as trimestre, marca_id, ${LINE_COUNT_SQL} from ref.venta_lineas group by 1, 2`,
  columns: [column("trimestre", "date"), column("marca_id", "integer"), ...LINE_COUNT_COLUMNS],
  rules: [
    group("trimestre", "fecha_negocio", { grain: "quarter", yearStartMonth: 1, zone: null }),
    group("marca_id"),
    ...LINE_COUNTS,
  ],
};

/** Receipts by the day they were sold, in a model's zone. */
const salesByMoment = (zone: string): SummarySpec => ({
  id: 105,
  of: "ventas",
  rows: 1,
  sql: `select (vendido_en at time zone '${zone}')::date as dia, tienda_id, sum(total) as total, count(*) as n from ref.ventas group by 1, 2`,
  columns: [
    column("dia", "date"),
    column("tienda_id", "integer"),
    column("total", "decimal"),
    column("n", "integer"),
  ],
  rules: [
    group("dia", "vendido_en", { grain: "day", zone }),
    group("tienda_id"),
    { kind: "sum", column: "total", source: "total" },
    { kind: "count", column: "n", source: null },
  ],
});

function summaryOf(spec: SummarySpec): ModelSummary {
  return {
    datasetId: uuidOf(spec.id),
    summaryOf: { datasetId: idOf(spec.of), columns: [...spec.rules] },
    columns: spec.columns,
    policy: spec.policy ?? NO_POLICY,
    rows: spec.rows ?? 0,
    place: placeOf(spec.sql, spec.location),
  };
}

function datasets(
  summaries: readonly SummarySpec[],
  policies: Partial<Record<Source, DataAccessPolicy>> = {},
) {
  return new Map(
    SOURCES.map((source): [string, ModelDataset] => [
      idOf(source),
      {
        definition: { columns: columnsOf(source), parameters: [] },
        policy: policies[source] ?? NO_POLICY,
        places: [placeOf(`select * from ref.${source}`)],
        summaries: summaries.filter((spec) => spec.of === source).map(summaryOf),
      },
    ]),
  );
}

// ── Asking ─────────────────────────────────────────────────────────────────────────────

const A: Config = { zone: "Europe/Madrid", weekStart: 1, yearStartMonth: 4, currency: "XAA" };
const B: Config = { zone: "Asia/Kolkata", weekStart: 7, yearStartMonth: 1, currency: "XQB" };
const EVERYTHING: AccessSubject = { grants: new Map(), seesSensitive: true };

interface Ask {
  readonly model: DataModel;
  readonly summaries: readonly SummarySpec[];
  readonly policies?: Partial<Record<Source, DataAccessPolicy>>;
  readonly subject?: AccessSubject;
}

async function ask(question: Record<string, unknown>, options: Ask): Promise<DataModelAnswer> {
  statements = [];
  return answerModelQuestion({
    model: options.model,
    question: { model: MODEL_ID, ...question },
    datasets: datasets(options.summaries, options.policies),
    subject: options.subject ?? EVERYTHING,
    workspace: { currency: "XAA", locale: "es", timezone: "UTC", weekStart: 1 },
    now: new Date("2026-10-01T00:00:00Z"),
    comparisonRule: async () => null,
    run: async (statement) => {
      statements.push(statement);
      // One session, which takes one statement at a time.
      const result = await inSession(() =>
        executeQuery({
          session,
          capabilities: POSTGRES_MANIFEST.capabilities,
          query: statement.query,
          limits: {
            maxRows: 50_000,
            timeoutMs: 60_000,
            maxResultBytes: 64 * 1024 * 1024,
            maxBytesRead: 10 ** 12,
          },
          access: null,
          appliedAccess: statement.access,
        }),
      );
      return { rows: result.rows, truncated: result.truncated };
    },
  });
}

/** The summaries the last question read, by their number. */
const used = () =>
  [...new Set(statements.flatMap((one) => one.datasets))]
    .filter((id) => id.startsWith("00000000-0000-4000-8000-0000000001"))
    .map((id) => Number(id.slice(-3)))
    .sort();

/** The response with summaries, that of the detail and which summaries it read. */
async function both(question: Record<string, unknown>, options: Ask) {
  const plain = await ask(question, { ...options, summaries: [] });
  expect(used()).toEqual([]);
  const summed = await ask(question, options);
  return { plain, summed, used: used() };
}

const reasonOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return (error as { details?: { reason?: string } }).details?.reason ?? String(error);
  }
  return "no falló";
};

// ── Random ─────────────────────────────────────────────────────────────────────────────

const LINE_MEASURES = ["venta", "unidades", "lineas", "promedio", "mayor", "boletas"];

describe("preguntas al azar", () => {
  const cases = async (config: Config, seed: number) => {
    const dice = random(seed);
    const model = buildModel(config);
    const brands = data.records("marcas").map((row) => row.nombre as string);
    const regions = [...new Set(data.records("tiendas").map((row) => row.region as string))];
    const summaries = [BY_DAY, BY_MONTH, BY_WEEK, BY_QUARTER];
    const counted = new Map<number, number>();
    let detail = 0;
    for (let i = 0; i < 70; i += 1) {
      const measures = dice.some(LINE_MEASURES, 3);
      if (measures.length === 0) measures.push("venta");
      const dimensions = dice.some(
        ["region", "tienda", "marca", "cadena", "canal", "fecha", "evento"],
        3,
      );
      const by = dimensions.map((dimension) =>
        dimension === "fecha"
          ? { dimension, level: dice.pick(["day", "week", "month", "quarter", "year"]) }
          : { dimension },
      );
      const filters = dice.some(
        [
          { field: "region", op: "eq", value: dice.pick(regions) },
          { field: "marca", op: "in", value: [dice.pick(brands), dice.pick(brands)] },
          { field: "fecha", op: "between", value: ["2026-08-10", "2026-09-05"] },
          { field: "fecha", op: "between", value: ["2026-07-01", "2026-09-30"] },
          { field: "fecha", op: "gte", value: "2026-09-01" },
          { field: "fecha", op: "lt", value: "2026-08-03" },
          { field: "canal", op: "eq", value: 1 },
        ],
        2,
      );
      const question = { measures, by, filters };
      const { plain, summed, used: read } = await both(question, { model, summaries });
      expect(summed, `caso ${i} ${JSON.stringify(question)}`).toEqual(plain);
      if (read.length === 0) detail += 1;
      for (const id of read) counted.set(id, (counted.get(id) ?? 0) + 1);
    }
    return { counted, detail };
  };

  it("dan lo mismo que el detalle, y usan los resúmenes que responden", {
    timeout: 600_000,
  }, async () => {
    const { counted, detail } = await cases(A, 5);
    // Each summary answered at some time, and some questions went to the detail.
    for (const spec of [BY_DAY, BY_MONTH, BY_WEEK, BY_QUARTER]) {
      expect(counted.get(spec.id) ?? 0, `resumen ${spec.id}`).toBeGreaterThan(0);
    }
    expect(detail).toBeGreaterThan(0);
  });

  it("con otra semana y otro año, lo mismo", { timeout: 600_000 }, async () => {
    const { counted } = await cases(B, 13);
    expect(counted.get(BY_MONTH.id) ?? 0).toBeGreaterThan(0);
    // Its weeks start on Sunday: the summary's, on Monday. By week it is not used.
    const weekly = { measures: ["venta"], by: [{ dimension: "fecha", level: "week" }] };
    const {
      plain,
      summed,
      used: read,
    } = await both(weekly, {
      model: buildModel(B),
      summaries: [BY_WEEK],
    });
    expect(summed).toEqual(plain);
    expect(read).toEqual([]);
    const sameStart = await both(weekly, { model: buildModel(A), summaries: [BY_WEEK] });
    expect(sameStart.summed).toEqual(sameStart.plain);
    expect(sameStart.used).toEqual([BY_WEEK.id]);
  });
});

// ── When yes and when no ────────────────────────────────────────────────────────────────

describe("cuál responde", () => {
  const model = buildModel(A);

  it("a daily summary preserves the question's declared time level in both periods", async () => {
    for (const level of ["day", "week", "month"]) {
      const result = await both(
        {
          measures: ["venta"],
          by: [{ dimension: "fecha", level }],
          filters: [{ field: "fecha", op: "between", value: ["2026-09-01", "2026-09-30"] }],
          compare: { kind: "previous_period" },
        },
        { model, summaries: [BY_DAY] },
      );
      expect(result.plain.rows.length).toBeGreaterThan(0);
      expect(result.summed).toEqual(result.plain);
      expect(result.used).toEqual([BY_DAY.id]);
    }
  });

  it("el de menos filas entre los que responden", async () => {
    const question = { measures: ["venta"], by: [{ dimension: "marca" }] };
    // By brand the daily, monthly and quarterly ones answer; the quarterly is the smallest.
    const {
      plain,
      summed,
      used: read,
    } = await both(question, {
      model,
      summaries: [BY_DAY, BY_MONTH, BY_QUARTER],
    });
    expect(summed).toEqual(plain);
    expect(read).toEqual([BY_QUARTER.id]);
  });

  it("por mes responde el mensual; por día, solo el diario", async () => {
    const monthly = { measures: ["venta", "lineas"], by: [{ dimension: "fecha", level: "month" }] };
    expect((await both(monthly, { model, summaries: [BY_MONTH] })).used).toEqual([BY_MONTH.id]);
    const daily = { measures: ["venta"], by: [{ dimension: "fecha", level: "day" }] };
    expect((await both(daily, { model, summaries: [BY_MONTH] })).used).toEqual([]);
    expect((await both(daily, { model, summaries: [BY_DAY, BY_MONTH] })).used).toEqual([BY_DAY.id]);
  });

  it("un filtro que parte el mes no lo usa; uno entre bordes de meses, sí", async () => {
    const cut = (value: readonly string[]) => ({
      measures: ["venta"],
      by: [{ dimension: "marca" }],
      filters: [{ field: "fecha", op: "between", value }],
    });
    const parted = await both(cut(["2026-08-10", "2026-09-05"]), { model, summaries: [BY_MONTH] });
    expect(parted.summed).toEqual(parted.plain);
    expect(parted.used).toEqual([]);
    const whole = await both(cut(["2026-08-01", "2026-09-30"]), { model, summaries: [BY_MONTH] });
    expect(whole.summed).toEqual(whole.plain);
    expect(whole.used).toEqual([BY_MONTH.id]);
  });

  it("lo que no se suma, ni lo que no trae, sale del detalle", async () => {
    const distinct = { measures: ["boletas"], by: [{ dimension: "marca" }] };
    expect((await both(distinct, { model, summaries: [BY_DAY] })).used).toEqual([]);
    // The strings count by date: the join needs the day as is, and the monthly one does not have
    // it.
    const chains = { measures: ["venta"], by: [{ dimension: "cadena" }] };
    const monthly = await both(chains, { model, summaries: [BY_MONTH] });
    expect(monthly.summed).toEqual(monthly.plain);
    expect(monthly.used).toEqual([]);
    const daily = await both(chains, { model, summaries: [BY_DAY] });
    expect(daily.summed).toEqual(daily.plain);
    expect(daily.used).toEqual([BY_DAY.id]);
  });

  it("una medida que el resumen no responde deja su grupo entero en el detalle", async () => {
    // Both are counted in the same statement: it goes whole to the detail.
    const together = { measures: ["lineas", "boletas"], by: [{ dimension: "marca" }] };
    const same = await both(together, { model, summaries: [BY_DAY] });
    expect(same.summed).toEqual(same.plain);
    expect(same.used).toEqual([]);
    // An amount goes along too (ADR 0437): the detail is read all the same, and once is enough.
    const amount = { measures: ["venta", "boletas"], by: [{ dimension: "marca" }] };
    const whole = await both(amount, { model, summaries: [BY_DAY] });
    expect(whole.summed).toEqual(whole.plain);
    expect(whole.used).toEqual([]);
    expect(statements).toHaveLength(1);
  });

  it("uno que no está donde se lee el detalle no se usa", async () => {
    const elsewhere = { ...BY_DAY, location: "otra-conexion" };
    const question = { measures: ["venta"], by: [{ dimension: "marca" }] };
    expect((await both(question, { model, summaries: [elsewhere] })).used).toEqual([]);
  });

  it("uno con una política que le quita algo a quien pide no se usa", async () => {
    const policy: DataAccessPolicy = {
      rows: [{ column: "marca_id", attribute: "marcas", attributeType: "number", operator: "in" }],
      columns: [],
    };
    const closed = { ...BY_DAY, policy };
    const question = { measures: ["venta"], by: [{ dimension: "marca" }] };
    expect((await both(question, { model, summaries: [closed] })).used).toEqual([]);
  });
});

describe("una fecha que es un momento", () => {
  it("cortada por día en la zona del modelo responde por mes", async () => {
    const model = buildModel(A);
    const question = {
      measures: ["boletas_total"],
      by: [{ dimension: "fecha", level: "month" }, { dimension: "region" }],
      relations: ["momento"],
    };
    const {
      plain,
      summed,
      used: read,
    } = await both(question, {
      model,
      summaries: [salesByMoment(A.zone)],
    });
    expect(summed).toEqual(plain);
    expect(read).toEqual([105]);
  });

  it("cortada en otra zona no se usa", async () => {
    const model = buildModel(B);
    const question = {
      measures: ["boletas_total"],
      by: [{ dimension: "fecha", level: "month" }],
      relations: ["momento"],
    };
    const {
      plain,
      summed,
      used: read,
    } = await both(question, {
      model,
      summaries: [salesByMoment(A.zone)],
    });
    expect(summed).toEqual(plain);
    expect(read).toEqual([]);
  });
});

describe("lo que se revisa igual", () => {
  it("una fecha declarada momento que no trae zona se rechaza también con el resumen", async () => {
    const model = buildModel(A, (built) => {
      const lines = must(built.tables.lineas);
      if (lines.kind === "rows") {
        built.tables.lineas = {
          ...lines,
          otherDates: { carga: { column: "cargado_en", kind: "instant", grain: "day" } },
        };
      }
    });
    const loaded: SummarySpec = {
      id: 106,
      of: "venta_lineas",
      sql: `select cargado_en::date as dia, ${LINE_COUNT_SQL} from ref.venta_lineas group by 1`,
      columns: [column("dia", "date"), ...LINE_COUNT_COLUMNS],
      rules: [group("dia", "cargado_en", { grain: "day", zone: A.zone }), ...LINE_COUNTS],
    };
    const question = {
      measures: ["venta"],
      by: [{ dimension: "fecha", level: "month" }],
      relations: ["carga"],
    };
    const plain = await reasonOf(ask(question, { model, summaries: [] }));
    const summed = await reasonOf(ask(question, { model, summaries: [loaded] }));
    expect(summed).toBe(plain);
  });
});

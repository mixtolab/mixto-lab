/**
 * The engine of a data model (F5a task 2, ADR 0237) against a real Postgres, with the reference
 * data (made up). Each figure of the engine is compared with the same count done here, by hand,
 * over the rows in memory: this file uses nothing of the compiler to know what it has to give.
 */
import { createPostgresConnector, POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createReaderAccount, type ReaderAccount } from "@mixto/connector-postgres/testing";
import type { ConnectorSession, SqlDialect } from "@mixto/connectors";
import { createTestContext } from "@mixto/connectors/testing";
import {
  type AccessSubject,
  type DataAccessPolicy,
  type DatasetColumn,
  plainColumn,
} from "@mixto/core";
import type { DataModel, DataModelAnswer } from "@mixto/core/data-model";
import { parseFormula } from "@mixto/core/formula";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  compileQuery,
  executeQuery,
  parseTemplate,
  resolveParameters,
  withCalculatedColumns,
} from "@mixto/query";
import {
  answerModelQuestion,
  type ModelDataset,
  type ModelEngineInput,
  type ModelStatement,
} from "@mixto/query/model";
import { loadIntoPostgres, type TableName } from "@mixto/reference-data";
import { type Run, runInMemory, SHORT_CONFIG } from "@mixto/reference-data/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildModel,
  type Config,
  columnsOf,
  idOf,
  must,
  random,
  relation,
  SOURCES,
  type Source,
} from "./testing/model-fixture";
import { untilTogether } from "./testing/together";
import { turnsOf } from "./turns";

const MODEL_ID = "11111111-1111-4111-8111-111111111111";
const LOCALE = "es";

let t: TestDatabase;
let session: ConnectorSession;
/**
 * The account the connector queries with: the one that administers the server does not serve (ADR
 * 0234).
 */
let reader: ReaderAccount;
let data: Run;
/** These tests read in one session, which takes one statement at a time. */
const inSession = turnsOf(1);
/** The statements the last question ran. */
let statements: ModelStatement[] = [];

beforeAll(async () => {
  t = await createTestDatabase();
  reader = await createReaderAccount(t.url);
  data = await runInMemory(SHORT_CONFIG);
  await loadIntoPostgres(SHORT_CONFIG, { connectionString: t.url, schema: "ref" });
  const url = new URL(t.url);
  const connector = createPostgresConnector();
  session = await connector.open(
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

// ── The datasets ───────────────────────────────────────────────────────────────────────

const NO_POLICY: DataAccessPolicy = { rows: [], columns: [] };

interface Setup {
  policies?: Partial<Record<Source, DataAccessPolicy>>;
  /** The text of a dataset's query, if it is not «all the rows». */
  queries?: Partial<Record<Source, string>>;
  /** Columns the query adds to the table's. */
  extra?: Partial<Record<Source, DatasetColumn[]>>;
  /** What the dataset says of its columns (currency, unit). */
  said?: Partial<Record<Source, Record<string, Partial<DatasetColumn>>>>;
  /** The source dialect, if it is not the app's: one that does not know all Postgres knows. */
  dialect?: SqlDialect;
  /**
   * In which places each dataset can be read, first the preferred one. Without saying so, in one.
   */
  places?: Partial<Record<Source, readonly string[]>>;
}

function datasets(setup: Setup = {}): Map<string, ModelDataset> {
  return new Map(
    SOURCES.map((source) => {
      const text = setup.queries?.[source] ?? `select * from ref.${source} -- todas`;
      const dataset: ModelDataset = {
        definition: {
          columns: [...columnsOf(source), ...(setup.extra?.[source] ?? [])].map((column) => ({
            ...column,
            ...setup.said?.[source]?.[column.name],
          })),
          parameters: [],
        },
        policy: setup.policies?.[source] ?? NO_POLICY,
        places: (setup.places?.[source] ?? ["una-conexion"]).map((location) => ({
          location,
          saved: location === "copias",
          dialect: setup.dialect ?? POSTGRES_MANIFEST.dialect,
          compile: (firstParameter, _table, names) => {
            const template = parseTemplate(text, POSTGRES_MANIFEST.dialect);
            const declarations = text.includes("{{")
              ? [
                  {
                    name: "minimo",
                    label: null,
                    type: "number" as const,
                    required: true,
                    default: null,
                    validation: { min: null, max: null, integer: true },
                  },
                ]
              : [];
            const context = {
              user: { email: "a@b.test", groups: [] },
              workspace: { timezone: "UTC", weekStart: 1 },
              now: new Date("2026-10-01T00:00:00Z"),
            };
            const query = compileQuery({
              template,
              declarations,
              values: resolveParameters(
                declarations,
                text.includes("{{") ? { minimo: 0 } : {},
                context,
              ),
              context,
              dialect: POSTGRES_MANIFEST.dialect,
              firstParameter,
            });
            return withCalculatedColumns(
              query,
              {
                columns: dataset.definition.columns,
                settings: { timezone: "UTC", weekStart: 1, today: "2026-10-01" },
                datetimes: {},
              },
              names,
              POSTGRES_MANIFEST.dialect,
              { keepOrder: false, firstParameter },
            );
          },
        })),
      };
      return [idOf(source), dataset];
    }),
  );
}

// ── The model ──────────────────────────────────────────────────────────────────────────

const A: Config = {
  zone: "Europe/Madrid",
  weekStart: 1,
  yearStartMonth: 4,
  currency: "XAA",
};
const B: Config = { zone: "Asia/Kolkata", weekStart: 7, yearStartMonth: 1, currency: "XQB" };

const model = (config: Config = A, change?: (model: DataModel) => void) =>
  buildModel(config, change);

// ── Asking ─────────────────────────────────────────────────────────────────────────────

const EVERYTHING: AccessSubject = { grants: new Map(), seesSensitive: true };

interface Ask {
  model?: DataModel;
  setup?: Setup;
  subject?: AccessSubject;
  currency?: string | null;
  /** Runs before each statement: that way the data changes halfway through a question. */
  before?: (statement: ModelStatement) => Promise<void>;
  /** Runs when each statement is asked for, without waiting for its turn in the session. */
  asked?: () => Promise<void>;
  now?: string;
  /** The comparison rules saved in the workspace. */
  rule?: ModelEngineInput["comparisonRule"];
}

async function ask(question: Record<string, unknown>, options: Ask = {}): Promise<DataModelAnswer> {
  statements = [];
  return answerModelQuestion({
    model: options.model ?? model(),
    question: { model: MODEL_ID, ...question },
    datasets: datasets(options.setup),
    subject: options.subject ?? EVERYTHING,
    workspace: {
      currency: options.currency === undefined ? "XAA" : options.currency,
      locale: LOCALE,
      timezone: "UTC",
      weekStart: 1,
    },
    now: new Date(options.now ?? "2026-10-01T00:00:00Z"),
    comparisonRule: options.rule ?? (async () => null),
    run: async (statement) => {
      statements.push(statement);
      await options.asked?.();
      const result = await inSession(async () => {
        // In its turn: what changes halfway is there for every statement that comes after.
        await options.before?.(statement);
        return executeQuery({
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
        });
      });
      return { rows: result.rows, truncated: result.truncated };
    },
  });
}

const reasonOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return (error as { details?: { reason?: string } }).details?.reason ?? String(error);
  }
  return "no falló";
};

// ── The count by hand ──────────────────────────────────────────────────────────────────

type Value = string | number | null;

function dayOfInstant(instant: string, zone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instant));
}

const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);
const plus = (day: string, days: number) => {
  const date = utc(day);
  date.setUTCDate(date.getUTCDate() + days);
  return iso(date);
};

function period(day: string, level: string, config: Config): string {
  if (level === "day") return day;
  if (level === "week") {
    let at = day;
    while (((utc(at).getUTCDay() + 6) % 7) + 1 !== config.weekStart) at = plus(at, -1);
    return at;
  }
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  if (level === "month") return `${day.slice(0, 7)}-01`;
  const size = level === "quarter" ? 3 : 12;
  let months = year * 12 + month - 1;
  while ((((months % 12) - (config.yearStartMonth - 1) + 12) % 12) % size !== 0) months -= 1;
  return `${Math.floor(months / 12)}-${String((months % 12) + 1).padStart(2, "0")}-01`;
}

const cents = (value: unknown) => Math.round(Number(value) * 100);

interface Line {
  venta_id: string;
  day: string;
  moment: string;
  region: string | null;
  tienda: string | null;
  cadena: string | null;
  marca: string | null;
  canal: number;
  cliente: number | null;
  cents: number;
  unidades: number;
}

function lines(): Line[] {
  const index = <K extends Value>(table: TableName, key: string) =>
    new Map(data.records(table).map((row) => [row[key] as K, row]));
  const sales = index<string>("ventas", "venta_id");
  const stores = index<number>("tiendas", "tienda_id");
  const chains = index<number>("cadenas", "cadena_id");
  const brands = index<number>("marcas", "marca_id");
  const assigned = data.records("tiendas_cadena");
  return data.records("venta_lineas").map((row) => {
    const sale = sales.get(row.venta_id as string);
    const store = stores.get(row.tienda_id as number);
    const day = row.fecha_negocio as string;
    const link = assigned.find(
      (one) =>
        one.tienda_id === row.tienda_id &&
        (one.desde as string) <= day &&
        (one.hasta === null || (one.hasta as string) >= day),
    );
    return {
      venta_id: row.venta_id as string,
      day,
      moment: sale?.vendido_en as string,
      region: (store?.region as string | undefined) ?? null,
      tienda: (store?.nombre as string | undefined) ?? null,
      cadena: (chains.get(link?.cadena_id as number)?.nombre as string | undefined) ?? null,
      marca: (brands.get(row.marca_id as number)?.nombre as string | undefined) ?? null,
      canal: row.canal_id as number,
      cliente: (sale?.cliente_id as number | null | undefined) ?? null,
      cents: cents(row.importe_neto),
      unidades: row.unidades as number,
    };
  });
}

const MEASURES: Record<string, (rows: readonly Line[]) => number | null> = {
  venta: (rows) => rows.reduce((sum, row) => sum + row.cents, 0),
  unidades: (rows) => rows.reduce((sum, row) => sum + row.unidades, 0),
  lineas: (rows) => rows.length,
  boletas: (rows) => new Set(rows.map((row) => row.venta_id)).size,
  compradores: (rows) => new Set(rows.flatMap((row) => row.cliente ?? [])).size,
  promedio: (rows) => rows.reduce((sum, row) => sum + row.cents, 0) / rows.length / 100,
  mayor: (rows) => Math.max(...rows.map((row) => row.cents)),
};

/** The engine's figure in the same unit as that of `MEASURES`. */
function figure(measure: string, value: unknown): number | null {
  if (value === null) return null;
  if (measure === "venta" || measure === "mayor") return cents(value);
  return Number(value);
}

interface Cut {
  dimension: string;
  level?: string;
}

function cutOf(row: Line, cut: Cut, config: Config, byMoment: boolean): Value {
  if (cut.dimension === "fecha") {
    const day = byMoment ? dayOfInstant(row.moment, config.zone) : row.day;
    return period(day, cut.level ?? "day", config);
  }
  return row[cut.dimension as "region" | "tienda" | "cadena" | "marca" | "canal"];
}

interface Filter {
  field: string;
  op: string;
  value?: unknown;
}

function passes(row: Line, filter: Filter, config: Config, byMoment: boolean): boolean {
  const got: Value =
    filter.field === "fecha"
      ? byMoment
        ? dayOfInstant(row.moment, config.zone)
        : row.day
      : row[filter.field as "region" | "marca" | "canal"];
  const value = filter.value as Value & Value[];
  switch (filter.op) {
    case "eq":
      return got === value;
    case "ne":
      return got !== null && got !== value;
    case "in":
      return got !== null && (value as Value[]).includes(got);
    case "between":
      return (
        got !== null && got >= must((value as Value[])[0]) && got <= must((value as Value[])[1])
      );
    case "gte":
      return got !== null && got >= (value as string);
    case "is_null":
      return got === null;
    default:
      throw new Error(filter.op);
  }
}

function expected(
  rows: readonly Line[],
  measures: readonly string[],
  by: readonly Cut[],
  filters: readonly Filter[],
  config: Config,
  byMoment = false,
): Map<string, (number | null)[]> {
  const groups = new Map<string, Line[]>();
  for (const row of rows) {
    if (!filters.every((filter) => passes(row, filter, config, byMoment))) continue;
    const key = JSON.stringify(by.map((cut) => cutOf(row, cut, config, byMoment)));
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [row]);
    else list.push(row);
  }
  if (by.length === 0 && groups.size === 0) groups.set("[]", []);
  return new Map(
    [...groups].map(([key, list]) => [
      key,
      measures.map((name) => {
        const empty = list.length === 0 && (name === "venta" || name === "unidades");
        if (empty || (list.length === 0 && (name === "promedio" || name === "mayor"))) return null;
        return must(MEASURES[name])(list);
      }),
    ]),
  );
}

function got(answer: DataModelAnswer, cuts: number): Map<string, (number | null)[]> {
  return new Map(
    answer.rows.map((row) => [
      JSON.stringify(row.slice(0, cuts)),
      row.slice(cuts).map((value, i) => figure(must(answer.columns[cuts + i]).name, value)),
    ]),
  );
}

function expectSame(
  found: Map<string, (number | null)[]>,
  wanted: Map<string, (number | null)[]>,
  note = "",
): void {
  expect([...found.keys()].sort(), note).toEqual([...wanted.keys()].sort());
  for (const [key, values] of wanted) {
    const mine = must(found.get(key));
    values.forEach((value, i) => {
      if (value === null) expect(mine[i], `${note} ${key} #${i}`).toBeNull();
      else expect(mine[i], `${note} ${key} #${i}`).toBeCloseTo(value, 6);
    });
  }
}

const regions = () => [...new Set(data.records("tiendas").map((row) => row.region as string))];

// ── The tests ──────────────────────────────────────────────────────────────────────────

describe("cortes y filtros al azar", () => {
  const cases = async (config: Config, seed: number, subject?: AccessSubject, only?: string) => {
    const dice = random(seed);
    const all = lines().filter((row) => only === undefined || row.region === only);
    const brands = data.records("marcas").map((row) => row.nombre as string);
    const the = model(config);
    let compared = 0;
    for (let i = 0; i < 60; i += 1) {
      const measures = dice.some(Object.keys(MEASURES), 3);
      if (measures.length === 0) measures.push("venta");
      const dimensions = dice.some(["region", "tienda", "marca", "cadena", "canal", "fecha"], 3);
      const by: Cut[] = dimensions.map((dimension) =>
        dimension === "fecha"
          ? { dimension, level: dice.pick(["day", "week", "month", "quarter", "year"]) }
          : { dimension },
      );
      const filters = dice.some<Filter>(
        [
          { field: "region", op: "eq", value: dice.pick(regions()) },
          { field: "region", op: "ne", value: dice.pick(regions()) },
          { field: "marca", op: "in", value: [dice.pick(brands), dice.pick(brands)] },
          { field: "fecha", op: "between", value: ["2026-08-10", "2026-09-05"] },
          { field: "fecha", op: "gte", value: "2026-09-01" },
          { field: "canal", op: "eq", value: 1 },
        ],
        2,
      );
      const byMoment = dice.next() < 0.3;
      const question = {
        measures,
        by,
        filters,
        relations: byMoment ? ["momento"] : [],
      };
      // `momento` is the other date of the sales, not of the lines: the lines stay on theirs.
      const answer = await ask(question, {
        model: the,
        ...(subject === undefined ? {} : { subject }),
      });
      const wanted = expected(all, measures, by, filters, config);
      compared += wanted.size;
      expectSame(got(answer, by.length), wanted, `caso ${i} ${JSON.stringify(question)}`);
    }
    // That the random questions really compare, and not empty answers.
    expect(compared).toBeGreaterThan(500);
  };

  it("dan lo mismo que la cuenta a mano", { timeout: 300_000 }, async () => {
    await cases(A, 7);
  });

  it("con otra zona, otra semana y otro año dan lo suyo", { timeout: 300_000 }, async () => {
    await cases(B, 11);
  });
});

// ── Relationships and broken data ──────────────────────────────────────────────────────

describe("relaciones", () => {
  it("un camino ambiguo se rechaza nombrándolo, y el que se pide vale", async () => {
    const the = model(A, (m) => {
      must(m.relations.linea_tienda).default = false;
    });
    await expect(
      ask({ measures: ["venta"], by: [{ dimension: "region" }] }, { model: the }),
    ).rejects.toMatchObject({ details: { reason: "ambiguous_path" } });
    const answer = await ask(
      { measures: ["venta"], by: [{ dimension: "region" }], relations: ["venta_tienda"] },
      { model: the },
    );
    expectSame(got(answer, 1), expected(lines(), ["venta"], [{ dimension: "region" }], [], A));
  });

  const repeated: readonly [Source, string, string, string][] = [
    [
      "marcas",
      "select * from ref.marcas union all select * from ref.marcas where marca_id = 1",
      "marca",
      "linea_marca",
    ],
    [
      "tiendas_cadena",
      `select * from ref.tiendas_cadena union all
       select tienda_id, cadena_id, desde + 3, hasta from ref.tiendas_cadena where tienda_id = 1`,
      "cadena",
      "linea_cadena",
    ],
    [
      "calendario",
      "select * from ref.calendario union all select * from ref.calendario where fecha = '2026-08-03'",
      "evento",
      "calendario",
    ],
  ];
  it.each(repeated)(
    "una llave repetida en %s no entrega una suma inflada",
    async (source, query, dimension, name) => {
      const asked = ask(
        { measures: ["venta"], by: [{ dimension }] },
        { setup: { queries: { [source]: query } } },
      );
      await expect(asked).rejects.toMatchObject({
        details: { reason: "relation_key_not_unique", name },
      });
    },
  );

  it("una foto con la llave repetida en una fecha tampoco", async () => {
    const asked = ask(
      { measures: ["existencias"] },
      {
        setup: {
          queries: {
            inventario: `select * from ref.inventario union all
              (select * from ref.inventario order by fecha desc, tienda_id, variante_id limit 1)`,
          },
        },
      },
    );
    await expect(asked).rejects.toMatchObject({ details: { reason: "relation_key_not_unique" } });
  });

  it("una fecha declarada local que trae zona no se usa", async () => {
    const the = model(A, (m) => {
      const table = must(m.tables.ventas);
      if (table.kind === "rows") {
        table.otherDates = { momento: { column: "vendido_en", kind: "local", grain: "day" } };
      }
    });
    const asked = ask(
      {
        measures: ["boletas_total"],
        by: [{ dimension: "fecha", level: "month" }],
        relations: ["momento"],
      },
      { model: the },
    );
    await expect(asked).rejects.toMatchObject({ details: { reason: "date_type_mismatch" } });
  });
});

describe("una fuente que redondea los números aproximados", () => {
  it("no calcula ahí: pide una copia, sin mandarle nada", async () => {
    const { dialect } = POSTGRES_MANIFEST;
    const rounds = { ...dialect, grouping: { ...dialect.grouping, textRoundsFloats: true } };
    const asked = ask({ measures: ["venta"] }, { setup: { dialect: rounds } });
    await expect(asked).rejects.toMatchObject({ details: { reason: "needs_saved_copy" } });
    expect(statements).toEqual([]);
  });
});

describe("en qué lugar se responde", () => {
  /** All datasets in some places, except those said. */
  const at = (all: readonly string[], other: Setup["places"] = {}): Setup => ({
    places: { ...Object.fromEntries(SOURCES.map((source) => [source, all])), ...other },
  });
  const byRegion = { measures: ["venta"], by: [{ dimension: "region" }] };
  const locations = () => [...new Set(statements.map((one) => one.location))];

  it("en el que prefieren sus tablas, y cada sentencia dice qué datasets lee", async () => {
    const answer = await ask(byRegion, { setup: at(["copias", "conexion"]) });
    expect(answer.rows).toEqual((await ask(byRegion)).rows);
    await ask(byRegion, { setup: at(["copias", "conexion"]) });
    expect(locations()).toEqual(["copias"]);
    const read = new Set(statements.flatMap((one) => one.datasets));
    expect(read).toEqual(new Set([idOf("venta_lineas"), idOf("tiendas")]));
  });

  it("si una tabla no está ahí, la pregunta entera va a otro que tengan todas", async () => {
    for (const missing of ["venta_lineas", "tiendas"] as const) {
      await ask(byRegion, { setup: at(["copias", "conexion"], { [missing]: ["conexion"] }) });
      expect(statements.length).toBeGreaterThan(0);
      expect(locations()).toEqual(["conexion"]);
    }
    // One that does not get into the question changes nothing.
    await ask(byRegion, { setup: at(["copias", "conexion"], { marcas: ["conexion"] }) });
    expect(locations()).toEqual(["copias"]);
  });

  it("nunca junta dos: lo que solo se sabe al armar también vale", async () => {
    const parts: Record<string, unknown>[] = [
      { measures: ["pedidos"], currency: "XCC" },
      { measures: ["venta"], by: [{ dimension: "evento" }] },
      { measures: ["venta"], by: [{ dimension: "cadena" }] },
      { measures: ["venta", "presupuesto"], by: [{ dimension: "marca" }] },
      { measures: ["existencias", "venta"], by: [{ dimension: "fecha", level: "month" }] },
    ];
    for (const question of parts) {
      const wanted = await ask(question);
      const used = new Set(statements.flatMap((one) => one.datasets));
      expect(used.size).toBeGreaterThan(1);
      for (const source of SOURCES.filter((one) => used.has(idOf(one)))) {
        const setup = at(["copias", "conexion"], { [source]: ["conexion"] });
        const answer = await ask(question, { setup });
        expect(answer).toEqual(wanted);
        expect(locations(), `${JSON.stringify(question)} sin ${source}`).toEqual(["conexion"]);
      }
    }
  });

  it("junta tablas de dos conexiones solo donde estén las dos", async () => {
    const apart = at(["copias", "una"], { tiendas: ["copias", "otra"] });
    await ask(byRegion, { setup: apart });
    expect(locations()).toEqual(["copias"]);
    // And if there is nowhere, it names one without a copy, whichever is looked at first.
    for (const [setup, table] of [
      [at(["una"], { tiendas: ["otra"] }), "lineas"],
      [at(["copias", "una"], { tiendas: ["otra"] }), "tiendas"],
      [at(["una"], { tiendas: ["copias", "otra"] }), "lineas"],
      [at(["copias", "una"], { tiendas: [] }), "tiendas"],
    ] as const) {
      await expect(ask(byRegion, { setup })).rejects.toMatchObject({
        code: "conflict",
        details: { reason: "needs_saved_copy", table },
      });
      expect(statements).toEqual([]);
    }
  });

  it("la política de una tabla que la pregunta no nombra también cuenta", async () => {
    // The permission goes by stores: the statement reads it, even though nobody cuts by it.
    const setup = at(["copias", "una"], { tiendas: ["una"] });
    const subject = holding([must(regions()[0])]);
    await ask({ measures: ["venta"] }, { setup: { ...setup, ...BY_REGION }, subject });
    expect(locations()).toEqual(["una"]);
    expect(statements.every((one) => one.governed)).toBe(true);
  });
});

describe("fechas", () => {
  it.each([
    ["la primera configuración", A],
    ["la segunda", B],
  ])("un instante cae en el día de la zona del modelo, con %s", async (_, config) => {
    const sales = data.records("ventas");
    for (const level of ["day", "week", "month", "quarter", "year"]) {
      const answer = await ask(
        {
          measures: ["boletas_total"],
          by: [{ dimension: "fecha", level }],
          filters: [{ field: "fecha", op: "between", value: ["2026-08-03", "2026-09-20"] }],
          relations: ["momento"],
        },
        { model: model(config) },
      );
      const wanted = new Map<string, number>();
      for (const sale of sales) {
        const day = dayOfInstant(sale.vendido_en as string, config.zone);
        if (day < "2026-08-03" || day > "2026-09-20") continue;
        const key = JSON.stringify([period(day, level, config)]);
        wanted.set(key, (wanted.get(key) ?? 0) + cents(sale.total));
      }
      const found = new Map(answer.rows.map((row) => [JSON.stringify([row[0]]), cents(row[1])]));
      expect(found, level).toEqual(wanted);
    }
  });
});

describe("detalle distinto", () => {
  const budget = () => data.records("presupuestos");
  const names = () => new Set(data.records("marcas").map((row) => row.nombre as string));

  it("cada tabla se agrega sola: venta y presupuesto por marca y por mes", async () => {
    const by = [{ dimension: "marca" }, { dimension: "fecha", level: "month" }];
    const answer = await ask({ measures: ["venta", "presupuesto"], by });
    const wanted = new Map<string, [number | null, number | null]>();
    const at = (key: string) => {
      const found = wanted.get(key) ?? [null, null];
      wanted.set(key, found);
      return found;
    };
    for (const line of lines()) {
      const found = at(JSON.stringify([line.marca, period(line.day, "month", A)]));
      found[0] = (found[0] ?? 0) + line.cents;
    }
    for (const row of budget()) {
      const brand = names().has(row.marca as string) ? (row.marca as string) : null;
      const found = at(JSON.stringify([brand, row.mes]));
      found[1] = (found[1] ?? 0) + cents(row.importe);
    }
    const found = new Map(
      answer.rows.map((row) => [
        JSON.stringify([row[0], row[1]]),
        [row[2] === null ? null : cents(row[2]), row[3] === null ? null : cents(row[3])],
      ]),
    );
    expect(found).toEqual(wanted);
    expect(answer.notices).toContainEqual(
      expect.objectContaining({ code: "unmatched_rows", measure: "presupuesto" }),
    );
  });

  it("el presupuesto mensual no se reparte por día: va vacío y se avisa", async () => {
    const by = [{ dimension: "fecha", level: "day" }];
    const answer = await ask({ measures: ["venta", "presupuesto"], by });
    expect(answer.rows.every((row) => row[2] === null)).toBe(true);
    expect(answer.notices).toContainEqual({
      code: "measure_not_available",
      measure: "presupuesto",
      reason: "grain_not_available",
      name: "fecha",
    });
    expect(await reasonOf(ask({ measures: ["presupuesto"], by }))).toBe("grain_not_available");
  });

  it("un filtro que parte el mes, o una dimensión a la que no llega, tampoco", async () => {
    const half = [{ field: "fecha", op: "between", value: ["2026-08-01", "2026-08-15"] }];
    expect(await reasonOf(ask({ measures: ["presupuesto"], filters: half }))).toBe(
      "grain_not_available",
    );
    // It says what its data come by, which is what there is to choose whole.
    await expect(ask({ measures: ["presupuesto"], filters: half })).rejects.toMatchObject({
      details: { grain: "month" },
    });
    const whole = [{ field: "fecha", op: "between", value: ["2026-08-01", "2026-08-31"] }];
    const answer = await ask({ measures: ["presupuesto"], filters: whole });
    const august = budget().filter((row) => row.mes === "2026-08-01");
    expect(cents(answer.rows[0]?.[0])).toBe(august.reduce((n, row) => n + cents(row.importe), 0));
    expect(await reasonOf(ask({ measures: ["presupuesto"], by: [{ dimension: "region" }] }))).toBe(
      "grain_not_available",
    );
  });
});

describe("los primeros y el resto", () => {
  it("el resto se calcula desde el detalle, también lo que no se suma", async () => {
    const measures = ["venta", "boletas", "compradores", "promedio"];
    const answer = await ask({
      measures,
      by: [{ dimension: "tienda" }],
      sort: [{ field: "venta", direction: "desc" }],
      limit: { count: 3, rest: true },
    });
    const whole = expected(lines(), measures, [{ dimension: "tienda" }], [], A);
    const ordered = [...whole].sort((a, b) => (b[1][0] ?? 0) - (a[1][0] ?? 0));
    const top = new Set(ordered.slice(0, 3).map(([key]) => JSON.parse(key)[0] as string));
    expect(answer.restRow).toBe(3);
    // How many there were is said by the engine: the rows left no longer tell.
    expect(answer.rowsBeforeLimit).toBe(whole.size);
    expect(answer.rows.slice(0, 3).map((row) => row[0])).toEqual([...top]);
    const others = lines().filter((row) => !top.has(row.tienda as string));
    const rest = must(answer.rows[3]);
    expect(rest[0]).toBeNull();
    measures.forEach((name, i) => {
      expect(figure(name, rest[i + 1]), name).toBeCloseTo(must(must(MEASURES[name])(others)), 6);
    });
  });
});

// ── Snapshots ──────────────────────────────────────────────────────────────────────────

interface Stock {
  day: string;
  key: string;
  variant: number;
  region: string | null;
  units: number;
}

/** What the test takes for granted exists: if it is missing, it fails with a clear message. */
function stock(): Stock[] {
  const stores = new Map(data.records("tiendas").map((row) => [row.tienda_id, row]));
  return data.records("inventario").map((row) => ({
    day: row.fecha as string,
    key: `${row.tienda_id} ${row.variante_id}`,
    variant: row.variante_id as number,
    region: (stores.get(row.tienda_id)?.region as string | undefined) ?? null,
    units: row.existencias as number,
  }));
}

/** What the three stock measures by month and region give, by hand. */
function stockByMonth(rows: readonly Stock[], dates: readonly string[], allowed?: string) {
  const months = new Map<string, string[]>();
  for (const day of [...new Set(dates)].sort()) {
    const month = `${day.slice(0, 7)}-01`;
    months.set(month, [...(months.get(month) ?? []), day]);
  }
  const wanted = new Map<string, (number | null)[]>();
  for (const [month, days] of months) {
    const inMonth = rows.filter(
      (row) => days.includes(row.day) && (allowed === undefined || row.region === allowed),
    );
    for (const region of new Set(inMonth.map((row) => row.region))) {
      const mine = inMonth.filter((row) => row.region === region);
      const on = (day: string) => {
        const found = mine.filter((row) => row.day === day);
        return found.length === 0 ? null : found.reduce((n, row) => n + row.units, 0);
      };
      const perDay = days.map(
        (day) => new Set(mine.filter((r) => r.day === day).map((r) => r.variant)).size,
      );
      wanted.set(JSON.stringify([month, region]), [
        on(must(days.at(-1))),
        on(must(days[0])),
        mine.reduce((n, row) => n + row.units, 0) / days.length,
        perDay.reduce((n, size) => n + size, 0) / days.length,
      ]);
    }
  }
  return wanted;
}

const STOCK = ["existencias", "iniciales", "existencias_medias", "variantes"];
const stockQuestion = {
  measures: STOCK,
  by: [{ dimension: "fecha", level: "month" }, { dimension: "region" }],
};
const stockFound = (answer: DataModelAnswer) =>
  new Map(
    answer.rows.map((row) => [
      JSON.stringify([row[0], row[1]]),
      row.slice(2).map((value) => (value === null ? null : Number(value))),
    ]),
  );

describe("fotos", () => {
  it("no se suman en el tiempo: la última, la primera y el promedio de cada mes", async () => {
    const answer = await ask(stockQuestion);
    const rows = stock();
    const dates = rows.map((row) => row.day);
    expectSame(stockFound(answer), stockByMonth(rows, dates));
    expect(answer.notices).toContainEqual({
      code: "photo_date",
      measure: "existencias",
      period: "2026-08-01",
      date: "2026-08-31",
    });
  });

  it("sin corte de tiempo vale la última foto, y con un filtro, la última de lo filtrado", async () => {
    const rows = stock();
    const sumOn = (day: string) =>
      rows.filter((row) => row.day === day).reduce((n, row) => n + row.units, 0);
    const last = must(
      rows
        .map((row) => row.day)
        .sort()
        .at(-1),
    );
    const all = await ask({ measures: ["existencias"] });
    expect(Number(all.rows[0]?.[0])).toBe(sumOn(last));
    const until = await ask({
      measures: ["existencias"],
      filters: [{ field: "fecha", op: "lte", value: "2026-08-20" }],
    });
    expect(Number(until.rows[0]?.[0])).toBe(sumOn("2026-08-20"));
  });

  it("lo que no está en la foto elegida se cuenta", async () => {
    const answer = await ask(
      { measures: ["existencias"] },
      {
        setup: {
          queries: {
            inventario: `select * from ref.inventario
              where not (fecha = (select max(fecha) from ref.inventario) and tienda_id = 2)`,
          },
        },
      },
    );
    const rows = stock();
    const last = must(
      rows
        .map((row) => row.day)
        .sort()
        .at(-1),
    );
    const gone = new Set(rows.filter((row) => row.key.startsWith("2 ")).map((row) => row.key));
    expect(answer.notices).toContainEqual({
      code: "photo_missing",
      measure: "existencias",
      date: last,
      keys: gone.size,
    });
  });

  it("anotando solo los cambios vale lo último de cada llave", async () => {
    const the = model(A, (m) => {
      const table = must(m.tables.inventario);
      if (table.kind === "snapshot") table.gaps = "carry";
    });
    const changes = `select fecha, tienda_id, variante_id, existencias, cargado_en from (
        select *, lag(existencias) over (partition by tienda_id, variante_id order by fecha) as p
        from ref.inventario) as x where p is distinct from existencias`;
    const answer = await ask(stockQuestion, {
      model: the,
      setup: { queries: { inventario: changes } },
    });
    // By hand: each day, from the first change to the last, the latest of each key.
    const rows = stock().sort((a, b) => a.day.localeCompare(b.day));
    const previous = new Map<string, number>();
    const changed = rows.filter((row) => {
      const same = previous.get(row.key) === row.units;
      previous.set(row.key, row.units);
      return !same;
    });
    const first = must(changed[0]).day;
    const last = must(
      changed
        .map((row) => row.day)
        .sort()
        .at(-1),
    );
    const state = new Map<string, Stock>();
    const daily: Stock[] = [];
    for (let day = first; day <= last; day = plus(day, 1)) {
      for (const row of changed) if (row.day === day) state.set(row.key, row);
      for (const row of state.values()) daily.push({ ...row, day });
    }
    expectSame(
      stockFound(answer),
      stockByMonth(
        daily,
        daily.map((row) => row.day),
      ),
    );
  });
});

// ── Currencies ─────────────────────────────────────────────────────────────────────────

interface Order {
  day: string;
  currency: string | null;
  amount: number;
}

function orders(): Order[] {
  const branches = new Map(data.records("sucursales_exterior").map((row) => [row.codigo, row]));
  return data.records("pedidos_exterior").map((row) => ({
    day: row.fecha_local as string,
    currency:
      (row.moneda as string | null) ||
      (branches.get(row.sucursal_codigo)?.moneda as string | undefined) ||
      null,
    amount: Number(row.importe),
  }));
}

/**
 * The conversion done by hand: by currency, how much is left converted and how many rows without a
 * rate.
 */
function converted(
  target: string,
  gone: (currency: string, day: string) => boolean = () => false,
  list: readonly Order[] = orders(),
) {
  const rates = data
    .records("tipos_cambio")
    .filter((row) => !gone(row.moneda as string, row.fecha as string));
  const rateOf = (currency: string, day: string) => {
    if (currency === "XAA") return { value: 1, day };
    const found = rates
      .filter(
        (row) =>
          row.moneda === currency &&
          (row.fecha as string) <= day &&
          (row.fecha as string) >= plus(day, -7),
      )
      .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)))[0];
    return found === undefined
      ? null
      : { value: Number(found.por_unidad), day: found.fecha as string };
  };
  let total = 0;
  const missing = new Map<string, number>();
  const older = new Map<string, number>();
  let none = 0;
  for (const order of list) {
    const { currency, day, amount } = order;
    if (currency === null) {
      none += 1;
      continue;
    }
    if (currency === target) {
      total += amount;
      continue;
    }
    const from = rateOf(currency, day);
    const to = rateOf(target, day);
    if (from === null || to === null) {
      missing.set(currency, (missing.get(currency) ?? 0) + 1);
      continue;
    }
    if (from.day !== day || to.day !== day) older.set(currency, (older.get(currency) ?? 0) + 1);
    total += (amount * from.value) / to.value;
  }
  return { total, missing, older, none };
}

const noticed = (answer: DataModelAnswer, code: "rate_missing" | "rate_fallback") =>
  new Map(
    answer.notices.flatMap((one) => (one.code === code ? [[one.currency, one.rows] as const] : [])),
  );

describe("monedas", () => {
  it("sin moneda elegida las cifras salen separadas", async () => {
    const answer = await ask({ measures: ["pedidos"] });
    const wanted = new Map<string, number>();
    for (const { currency, amount } of orders()) {
      if (currency !== null) wanted.set(currency, (wanted.get(currency) ?? 0) + amount);
    }
    expect(answer.columns.map((column) => column.currency)).toEqual([...wanted.keys()].sort());
    answer.columns.forEach((column, i) => {
      expect(Number(answer.rows[0]?.[i])).toBeCloseTo(must(wanted.get(column.currency ?? "")), 6);
    });
  });

  it.each(["XAA", "XQB", "XCC"])("convierte fila por fila a %s", async (target) => {
    const answer = await ask({ measures: ["pedidos"], currency: target });
    const wanted = converted(target);
    expect(answer.columns[0]?.currency).toBe(target);
    expect(Number(answer.rows[0]?.[0]) / wanted.total).toBeCloseTo(1, 9);
    expect(noticed(answer, "rate_fallback")).toEqual(wanted.older);
    expect(noticed(answer, "rate_missing")).toEqual(wanted.missing);
  });

  it("lo que no tiene tasa queda fuera del total y se informa", async () => {
    const answer = await ask(
      { measures: ["pedidos"], currency: "XCC" },
      {
        setup: {
          queries: {
            tipos_cambio: `select * from ref.tipos_cambio
              where not (moneda = 'XQB' and fecha between '2026-08-05' and '2026-08-30')`,
          },
        },
      },
    );
    const wanted = converted(
      "XCC",
      (currency, day) => currency === "XQB" && day >= "2026-08-05" && day <= "2026-08-30",
    );
    expect(wanted.missing.get("XQB")).toBeGreaterThan(0);
    expect(Number(answer.rows[0]?.[0]) / wanted.total).toBeCloseTo(1, 9);
    expect(noticed(answer, "rate_missing")).toEqual(wanted.missing);
  });

  describe("con qué fecha se toma la tasa al cortar por otra", () => {
    // Each order with a second date, that of delivery, twelve days after the sale.
    const delivered: Setup = {
      queries: {
        pedidos_exterior: `select pedido_id, sucursal_codigo, vendido_en, fecha_local, hora_local,
          moneda, producto_codigo, unidades, importe,
          vendido_en + interval '12 days' as cargado_en from ref.pedidos_exterior`,
      },
    };
    const withDelivery = (dateUsed?: "default" | "asked") =>
      model(A, (m) => {
        if (m.rates && dateUsed) m.rates.dateUsed = dateUsed;
        const table = must(m.tables.pedidos);
        if (table.kind === "rows") {
          table.otherDates = { entrega: { column: "cargado_en", kind: "instant", grain: "day" } };
        }
      });
    const deliveryDays = () => {
      const sold = data.records("pedidos_exterior").map((row) => row.vendido_en as string);
      const list = orders();
      return list.map((order, i) => {
        const moment = new Date(Date.parse(must(sold[i])) + 12 * 86_400_000).toISOString();
        return { ...order, day: dayOfInstant(moment, A.zone) };
      });
    };
    const total = (answer: DataModelAnswer) =>
      answer.rows.reduce((sum, row) => sum + Number(row.at(-1)), 0);
    const byMonth = {
      measures: ["pedidos"],
      currency: "XCC",
      by: [{ dimension: "fecha", level: "month" }],
      relations: ["entrega"],
    };

    it.each([
      ["sin decir nada, la de la tabla", undefined, false],
      ["pidiendo la de la tabla", "default" as const, false],
      ["pidiendo la de la pregunta", "asked" as const, true],
    ])("%s, y el total es la suma de los cortes", async (_, dateUsed, asked) => {
      const options = { model: withDelivery(dateUsed), setup: delivered };
      const wanted = converted("XCC", undefined, asked ? deliveryDays() : orders());
      const cuts = await ask(byMonth, options);
      const whole = await ask({ ...byMonth, by: [] }, options);
      expect(total(whole) / wanted.total).toBeCloseTo(1, 9);
      expect(total(cuts) / total(whole)).toBeCloseTo(1, 9);
      expect(noticed(whole, "rate_fallback")).toEqual(wanted.older);
      expect(noticed(whole, "rate_missing")).toEqual(wanted.missing);
    });

    it("las dos fechas dan cifras distintas, y sin pedir otra fecha da igual", async () => {
      const usual = converted("XCC");
      const later = converted("XCC", undefined, deliveryDays());
      expect(later.total).not.toBeCloseTo(usual.total, 0);
      const answer = await ask(
        { measures: ["pedidos"], currency: "XCC" },
        { model: withDelivery("asked"), setup: delivered },
      );
      expect(total(answer) / usual.total).toBeCloseTo(1, 9);
    });
  });

  it("una tasa repetida en un día no convierte nada", async () => {
    const asked = ask(
      { measures: ["pedidos"], currency: "XAA" },
      {
        setup: {
          queries: {
            tipos_cambio:
              "select * from ref.tipos_cambio union all select * from ref.tipos_cambio where moneda = 'XQB'",
          },
        },
      },
    );
    await expect(asked).rejects.toMatchObject({ details: { reason: "relation_key_not_unique" } });
  });
});

// ── Permissions ────────────────────────────────────────────────────────────────────────

const rule = (column: string, attribute: string) => ({
  column,
  attribute,
  attributeType: "text" as const,
  operator: "in" as const,
});
const BY_REGION: Setup = {
  policies: { tiendas: { rows: [rule("region", "region")], columns: [] } },
};
const holding = (values: readonly string[] | "all", seesSensitive = true): AccessSubject => ({
  grants: new Map([
    ["region", values === "all" ? { all: true } : { all: false, values: [...values] }],
  ]),
  seesSensitive,
});

describe("lo que dicen las columnas de su moneda y su unidad", () => {
  const money = (currency: string | null) => ({ format: "currency" as const, currency });
  const unit = (name: string) => ({ format: "number" as const, unit: name });
  const net = (said: Partial<DatasetColumn>): Setup => ({
    said: { venta_lineas: { importe_neto: said } },
  });
  const columnsFor = async (measure: string, setup: Setup, rest: Record<string, unknown> = {}) =>
    (await ask({ measures: [measure], ...rest }, { setup })).columns.map(
      ({ currency, unit: own }) => [currency, own],
    );

  it("la medida que no dice nada toma la de la columna, y contar no toma ninguna", async () => {
    expect(await columnsFor("mayor", net(money("XQB")))).toEqual([["XQB", undefined]]);
    expect(await columnsFor("promedio", net(money(null)))).toEqual([["XAA", undefined]]);
    expect(await columnsFor("promedio", net(unit("kg")))).toEqual([[undefined, "kg"]]);
    const counted = { said: { venta_lineas: { venta_id: unit("kg") } } };
    expect(await columnsFor("boletas", counted)).toEqual([[undefined, undefined]]);
  });

  it("y con la moneda de la columna se convierte igual que si la dijera la medida", async () => {
    const asked = { measures: ["mayor"], currency: "XCC" };
    const fixed = model(A, (m) => {
      must(m.measures.mayor).format = {
        kind: "currency",
        currency: { kind: "fixed", currency: "XAA" },
      };
    });
    const bySaying = await ask(asked, { model: fixed });
    const byColumn = await ask(asked, { setup: net(money("XAA")) });
    expect(byColumn.rows).toEqual(bySaying.rows);
    expect(byColumn.rows).not.toEqual((await ask({ measures: ["mayor"] })).rows);
  });

  it.each([
    ["la medida dice otra moneda", "venta", net(money("XQB")), "importe_neto"],
    ["la medida dice plata y la columna, kilos", "venta", net(unit("kg")), "importe_neto"],
    [
      "cada una dice otra unidad",
      "unidades",
      { said: { venta_lineas: { unidades: unit("kg") } } },
      "unidades",
    ],
    [
      "la medida dice unidad y la columna, plata",
      "unidades",
      { said: { venta_lineas: { unidades: money(null) } } },
      "unidades",
    ],
    [
      "la moneda va por fila y la columna nombra una",
      "pedidos",
      { said: { pedidos_exterior: { importe: money("XAA") } } },
      "importe",
    ],
  ])("si %s, no se entrega la cifra", async (_, measure, setup: Setup, column) => {
    // Next to one that can be given: the other comes out empty and says why.
    const answer = await ask({ measures: [measure, "lineas"] }, { setup });
    expect(answer.notices).toContainEqual({
      code: "measure_not_available",
      measure,
      reason: "mixed_units",
      name: column,
    });
    expect(await reasonOf(ask({ measures: [measure] }, { setup }))).toBe("mixed_units");
  });

  it("lo que coincide, o no nombra moneda, no contradice", async () => {
    expect(await columnsFor("venta", net(money("XAA")))).toEqual([["XAA", undefined]]);
    expect(await columnsFor("venta", net(money(null)))).toEqual([["XAA", undefined]]);
    const units = { said: { venta_lineas: { unidades: unit("un") } } };
    expect(await columnsFor("unidades", units)).toEqual([[undefined, "un"]]);
    const rows = { said: { pedidos_exterior: { importe: money(null) } } };
    expect((await columnsFor("pedidos", rows)).length).toBeGreaterThan(1);
  });

  it.each([
    ["moneda", money("XQB")],
    ["unidad", unit("kg")],
  ])("la %s de una columna que no se ve tampoco se entrega", async (_, said) => {
    for (const hidden of ["hidden", "sensitive"] as const) {
      const setup: Setup = {
        ...net(said),
        policies: {
          venta_lineas: { rows: [], columns: [{ column: "importe_neto", class: hidden }] },
        },
      };
      const subject = { grants: new Map(), seesSensitive: false };
      const answer = await ask({ measures: ["mayor", "lineas"] }, { setup, subject });
      expect(answer.notices).toContainEqual({ code: "restricted", measure: "mayor" });
      expect(answer.columns[0]).not.toHaveProperty("currency");
      expect(answer.columns[0]).not.toHaveProperty("unit");
    }
  });
});

describe("cómo se escribe cada columna de la respuesta", () => {
  const money = { format: "currency" as const, currency: "XAA", decimals: 0 };
  const net = (said: Partial<DatasetColumn>): Setup => ({
    said: { venta_lineas: { importe_neto: said } },
  });
  const shapes = async (question: Record<string, unknown>, options: Ask = {}) =>
    (await ask(question, options)).columns.map(({ format, decimals }) => [format, decimals]);

  it("la medida que no dice nada toma la forma de su columna, y contar no toma ninguna", async () => {
    expect(await shapes({ measures: ["mayor"] }, { setup: net(money) })).toEqual([["currency", 0]]);
    for (const said of [
      { format: "plain" as const, decimals: 1 },
      { format: "percent" as const, decimals: 3 },
    ]) {
      expect(await shapes({ measures: ["mayor"] }, { setup: net(said) })).toEqual([
        [said.format, said.decimals],
      ]);
    }
    const counted = {
      said: { venta_lineas: { venta_id: { format: "plain" as const, decimals: 1 } } },
    };
    expect(await shapes({ measures: ["boletas"] }, { setup: counted })).toEqual([
      [undefined, undefined],
    ]);
  });

  it("lo que dice el modelo manda, y lo que no dice lo pone la columna", async () => {
    const own = (decimals?: number) =>
      model(A, (m) => {
        must(m.measures.mayor).format = {
          kind: "currency",
          currency: { kind: "fixed", currency: "XAA" },
          ...(decimals === undefined ? {} : { decimals }),
        };
      });
    const setup = net(money);
    expect(await shapes({ measures: ["mayor"] }, { setup, model: own() })).toEqual([
      ["currency", 0],
    ]);
    expect(await shapes({ measures: ["mayor"] }, { setup, model: own(3) })).toEqual([
      ["currency", 3],
    ]);
  });

  it("al convertir, los decimales de la columna no pasan a la otra moneda", async () => {
    const options = { setup: net(money) };
    expect(await shapes({ measures: ["mayor"], currency: "XCC" }, options)).toEqual([
      ["currency", undefined],
    ]);
  });

  it("al comparar, la diferencia se escribe como la cifra y la variación como una razón", async () => {
    const answer = await ask(
      {
        measures: ["mayor"],
        filters: [{ field: "fecha", op: "between", value: ["2026-09-01", "2026-09-30"] }],
        compare: { kind: "previous_period" },
      },
      { setup: net(money) },
    );
    expect(answer.columns.map(({ part, format }) => [part, format])).toEqual([
      [undefined, "currency"],
      ["comparison", "currency"],
      ["difference", "currency"],
      ["change", undefined],
    ]);
  });

  it("un corte toma la de su columna, y una fecha cortada por un nivel no", async () => {
    const setup: Setup = {
      said: {
        tiendas: { region: { unit: "zona" } },
        ventas: { fecha_negocio: { format: "date" } },
      },
    };
    const answer = await ask({ measures: ["venta"], by: [{ dimension: "region" }] }, { setup });
    expect(answer.columns[0]).toMatchObject({ name: "region", unit: "zona" });
    const byLevel = await ask(
      { measures: ["venta"], by: [{ dimension: "fecha", level: "month" }] },
      { setup },
    );
    expect(byLevel.columns[0]).not.toHaveProperty("format");
  });

  it("la forma de una columna que no se ve no se entrega", async () => {
    for (const hidden of ["hidden", "sensitive"] as const) {
      const setup: Setup = {
        ...net(money),
        policies: {
          venta_lineas: { rows: [], columns: [{ column: "importe_neto", class: hidden }] },
        },
      };
      const subject = { grants: new Map(), seesSensitive: false };
      const answer = await ask({ measures: ["mayor", "lineas"] }, { setup, subject });
      expect(answer.columns[0]).not.toHaveProperty("format");
      expect(answer.columns[0]).not.toHaveProperty("decimals");
    }
  });
});

describe("the columns a question brings, that the model does not declare (ADR 0368)", () => {
  const net = (agg: string) =>
    ({ kind: "measure", table: "lineas", column: "importe_neto", agg }) as const;
  const place = { kind: "dimension", table: "tiendas", column: "region" } as const;
  const sorted = (rows: DataModelAnswer["rows"]) =>
    [...rows].sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  it("give the same as the measures and cuts the model has over those columns", async () => {
    const declared = await ask({
      measures: ["mayor", "promedio"],
      by: [{ dimension: "region" }],
    });
    const brought = await ask({
      columns: { _most: net("max"), _mean: net("avg"), _place: place },
      measures: ["_most", "_mean"],
      by: [{ dimension: "_place" }],
    });
    expect(brought.rows.length).toBeGreaterThan(1);
    expect(sorted(brought.rows)).toEqual(sorted(declared.rows));
  });

  it("go together with those of the model, and filter and order", async () => {
    const [chosen] = regions();
    const answer = await ask({
      columns: { _place: place, _stores: { ...net("count_distinct"), column: "tienda_id" } },
      measures: ["venta", "_stores"],
      by: [{ dimension: "tienda" }],
      filters: [{ field: "_place", op: "eq", value: chosen }],
      sort: [{ field: "_stores", direction: "desc" }],
    });
    const rows = lines().filter((row) => row.region === chosen);
    const cut = [{ dimension: "tienda" }];
    expectSame(
      new Map(answer.rows.map((row) => [JSON.stringify([row[0]]), [figure("venta", row[1])]])),
      expected(rows, ["venta"], cut, [], A),
    );
    expect(new Set(answer.rows.map((row) => Number(row[2])))).toEqual(new Set([1]));
  });

  it("a snapshot is put together over time as it says, and never added up day after day", async () => {
    const by = [{ dimension: "tienda" }];
    const stock = { kind: "measure", table: "inventario", column: "existencias", agg: "sum" };
    const brought = await ask({
      columns: { _stock: { ...stock, overTime: "last" } },
      measures: ["_stock"],
      by,
    });
    expect(sorted(brought.rows)).toEqual(
      sorted((await ask({ measures: STOCK.slice(0, 1), by })).rows),
    );
    expect(await reasonOf(ask({ columns: { _stock: stock }, measures: ["_stock"] }))).toBe(
      "over_time_required",
    );
  });

  it("a date is cut by any level", async () => {
    const day = { kind: "dimension", table: "lineas", column: "fecha_negocio", date: true };
    const brought = await ask({
      columns: { _day: day },
      measures: ["venta"],
      by: [{ dimension: "_day", level: "month" }],
    });
    const common = await ask({ measures: ["venta"], by: [{ dimension: "fecha", level: "month" }] });
    expect(sorted(brought.rows)).toEqual(sorted(common.rows));
  });

  it("a date the model does not declare is read as its values come: a moment, in the zone", async () => {
    const without = model(A, (m) => {
      const table = must(m.tables.ventas);
      if (table.kind === "rows") delete table.otherDates;
    });
    const at = { kind: "dimension", table: "ventas", column: "vendido_en", date: true };
    const brought = await ask(
      {
        columns: { _at: at },
        measures: ["boletas_total"],
        by: [{ dimension: "_at", level: "month" }],
      },
      { model: without },
    );
    const declared = await ask({
      measures: ["boletas_total"],
      by: [{ dimension: "fecha", level: "month" }],
      relations: ["momento"],
    });
    expect(brought.rows.length).toBeGreaterThan(1);
    expect(sorted(brought.rows)).toEqual(sorted(declared.rows));
  });

  it("counts how many rows a table has, with its name", async () => {
    const answer = await ask({
      columns: { _rows: { kind: "rows", table: "lineas", label: "Sales" }, _place: place },
      measures: ["_rows"],
      by: [{ dimension: "_place" }],
    });
    const declared = await ask({ measures: ["lineas"], by: [{ dimension: "region" }] });
    expect(sorted(answer.rows)).toEqual(sorted(declared.rows));
  });

  it("are written like their column, and named as its dataset names them", async () => {
    const setup: Setup = {
      said: {
        venta_lineas: {
          importe_neto: { label: "Net amount", format: "currency", currency: "XAA", decimals: 0 },
        },
      },
    };
    const answer = await ask(
      {
        columns: { _most: net("max"), _place: place },
        measures: ["_most"],
        by: [{ dimension: "_place" }],
      },
      { setup },
    );
    expect(answer.columns[1]).toMatchObject({
      name: "_most",
      label: "Net amount",
      format: "currency",
      currency: "XAA",
      decimals: 0,
    });
    // Its dataset says no other name: whoever shows it uses that of the column.
    expect(answer.columns[0]).not.toHaveProperty("label");
  });

  it("only the rows of each person count", async () => {
    const mine = must(regions()[0]);
    const answer = await ask(
      {
        columns: { _place: place, _lines: net("count") },
        measures: ["_lines"],
        by: [{ dimension: "_place" }],
      },
      { setup: BY_REGION, subject: holding([mine]) },
    );
    const rows = lines().filter((row) => row.region === mine);
    expect(answer.rows).toEqual([[mine, expect.anything()]]);
    expect(Number(answer.rows[0]?.[1])).toBe(rows.length);
  });

  it("a protected one is refused or left empty, as if the model had declared it", async () => {
    const subject = { grants: new Map(), seesSensitive: false };
    const guarded = (source: Source, column: string, kind: "hidden" | "sensitive"): Setup => ({
      said: { [source]: { [column]: { label: "Secret" } } },
      policies: { [source]: { rows: [], columns: [{ column, class: kind }] } },
    });
    for (const kind of ["hidden", "sensitive"] as const) {
      const figures = await ask(
        { columns: { _most: net("max") }, measures: ["_most", "lineas"] },
        { setup: guarded("venta_lineas", "importe_neto", kind), subject },
      );
      expect(figures.rows[0]?.[0]).toBeNull();
      expect(JSON.stringify(figures.columns)).not.toContain("Secret");
    }
    const cut = { columns: { _place: place }, measures: ["venta"], by: [{ dimension: "_place" }] };
    const setup = guarded("tiendas", "region", "hidden");
    expect(await reasonOf(ask(cut, { setup, subject }))).toBe("unknown_name");
    const masked = await ask(cut, { setup: guarded("tiendas", "region", "sensitive"), subject });
    expect(masked.columns[0]).toMatchObject({ masked: true });
    expect(masked.rows.map((row) => row[0])).toEqual([null]);
  });

  it("one the table no longer brings is not calculated", async () => {
    const gone = { ...net("sum"), column: "peso" };
    const answer = await ask({ columns: { _gone: gone }, measures: ["_gone", "venta"] }).catch(
      (error) => error,
    );
    const said =
      answer instanceof Error ? (answer as { details?: object }).details : answer.notices;
    expect(JSON.stringify(said)).toContain("_gone");
  });
});

describe("a cut that goes by another column (ADR 0462)", () => {
  const PLACE: DatasetColumn = {
    name: "puesto",
    type: "integer",
    label: null,
    format: null,
    decimals: null,
    currency: null,
    unit: null,
    role: "dimension",
  };
  /** The brands with a place of their own: three share each one, and one has none. */
  const setup: Setup = {
    queries: {
      marcas: "select *, nullif(marca_id % 3, 0) * 10 as puesto from ref.marcas",
    },
    extra: { marcas: [PLACE] },
  };
  const placed = model(A, (one) => {
    must(one.dimensions.marca).orderBy = "puesto";
  });
  const byName = new Intl.Collator(LOCALE);
  const places = () =>
    new Map(
      data
        .records("marcas")
        .map((row) => [
          String(row.nombre),
          ((Number(row.marca_id) % 3) * 10 || null) as number | null,
        ]),
    );
  /** By hand: by their place, those without one at the end, and by name where it ties. */
  const inPlace = (names: readonly string[], turn = 1) => {
    const known = places();
    return [...names].sort((a, b) => {
      const [one, other] = [known.get(a) ?? null, known.get(b) ?? null];
      if (one !== other) {
        if (one === null || other === null) return one === null ? 1 : -1;
        return (one - other) * turn;
      }
      return byName.compare(a, b) * turn;
    });
  };
  const names = (answer: DataModelAnswer, at = 0) => answer.rows.map((row) => String(row[at]));
  const question = { measures: ["venta"], by: [{ dimension: "marca" }] };

  it("comes in that order, and turned around when it is asked so", async () => {
    const answer = await ask(question, { model: placed, setup });
    const wanted = inPlace(names(answer));
    expect(names(answer)).toEqual(wanted);
    // The order says something: it is not that of the names.
    expect(wanted).not.toEqual([...wanted].sort(byName.compare));
    expect(answer.columns[0]?.ordered).toEqual(wanted);

    const turned = await ask(
      { ...question, sort: [{ field: "marca", direction: "desc" }] },
      { model: placed, setup },
    );
    expect(names(turned)).toEqual(inPlace(wanted, -1));
    // What the values go by is the same, whichever way they were asked for.
    expect(turned.columns[0]?.ordered).toEqual(wanted);
  });

  it("gives the same figures as without it, and the first ones by a figure are the same", async () => {
    const plain = await ask(question, { setup });
    const answer = await ask(question, { model: placed, setup });
    expect(new Map(answer.rows.map(([name, sum]) => [name, sum]))).toEqual(
      new Map(plain.rows.map(([name, sum]) => [name, sum])),
    );
    expect(plain.columns[0]).not.toHaveProperty("ordered");

    const first = {
      ...question,
      sort: [{ field: "venta", direction: "desc" }],
      limit: { count: 4, rest: false },
    };
    const [with_, without] = [
      await ask(first, { model: placed, setup }),
      await ask(first, { setup }),
    ];
    expect(with_.rows).toEqual(without.rows);
    expect(with_.columns[0]?.ordered).toEqual(inPlace(names(with_)));
  });

  it("is said of the second of two cuts, whose rows do not tell it", async () => {
    const answer = await ask(
      { measures: ["venta"], by: [{ dimension: "tienda" }, { dimension: "marca" }] },
      { model: placed, setup },
    );
    expect(answer.columns[0]).not.toHaveProperty("ordered");
    expect(answer.columns[1]?.ordered).toEqual(inPlace([...new Set(names(answer, 1))]));
  });

  it("holds for the column a question brings", async () => {
    const brought = await ask(
      {
        columns: { _brand: { kind: "dimension", table: "marcas", column: "nombre" } },
        measures: ["venta"],
        by: [{ dimension: "_brand" }],
      },
      { model: placed, setup },
    );
    expect(names(brought)).toEqual(inPlace(names(brought)));
  });

  it("goes by its own values for whoever cannot see that column, without telling it", async () => {
    const closed: Setup = {
      ...setup,
      policies: { marcas: { rows: [], columns: [{ column: "puesto", class: "sensitive" }] } },
    };
    const subject: AccessSubject = { grants: new Map(), seesSensitive: false };
    const answer = await ask(question, { model: placed, setup: closed, subject });
    expect(names(answer)).toEqual([...names(answer)].sort(byName.compare));
    expect(answer.columns[0]).not.toHaveProperty("ordered");
  });

  it("goes by its own values when the column is no longer there: no figure is lost", async () => {
    const answer = await ask(question, { model: placed });
    expect(answer.rows).toEqual((await ask(question)).rows);
  });
});

describe("permisos", () => {
  it("un permiso por número sobre un `oid` deja las mismas filas que sobre un entero", async () => {
    const by = (column: string): Setup => ({
      queries: { tiendas: "select *, tienda_id::oid as llave_oid from ref.tiendas -- oid" },
      extra: {
        tiendas: [
          {
            name: "llave_oid",
            type: "integer",
            label: null,
            format: null,
            decimals: null,
            currency: null,
            unit: null,
            role: "dimension",
          },
        ],
      },
      policies: {
        tiendas: {
          rows: [{ ...rule(column, "tienda"), attributeType: "number" }],
          columns: [],
        },
      },
    });
    const subject: AccessSubject = {
      grants: new Map([["tienda", { all: false, values: ["1"] }]]),
      seesSensitive: true,
    };
    const asked = { measures: ["venta"], by: [{ dimension: "tienda" }] };
    const byInteger = await ask(asked, { setup: by("tienda_id"), subject });
    expect(byInteger.rows).toHaveLength(1);
    expect((await ask(asked, { setup: by("llave_oid"), subject })).rows).toEqual(byInteger.rows);
  });

  const mine = () => must(regions()[0]);

  it("la política de tiendas sigue las relaciones, se corte o no por tienda", async () => {
    const measures = ["venta", "boletas", "compradores"];
    for (const by of [[], [{ dimension: "marca" }], [{ dimension: "fecha", level: "week" }]]) {
      const answer = await ask({ measures, by }, { setup: BY_REGION, subject: holding([mine()]) });
      const rows = lines().filter((row) => row.region === mine());
      expectSame(got(answer, by.length), expected(rows, measures, by, [], A));
      expect(answer.notices).toContainEqual({ code: "restricted", measure: "venta" });
    }
  });

  it("al azar, nadie recibe una cifra de otra región", { timeout: 300_000 }, async () => {
    const region = mine();
    const dice = random(23);
    const rows = lines().filter((row) => row.region === region);
    for (let i = 0; i < 40; i += 1) {
      const measures = dice.some(Object.keys(MEASURES), 3);
      if (measures.length === 0) measures.push("unidades");
      const by: Cut[] = dice
        .some(["region", "tienda", "marca", "cadena", "canal"], 3)
        .map((dimension) => ({ dimension }));
      const filters = dice.some<Filter>(
        [
          { field: "region", op: "ne", value: region },
          { field: "region", op: "in", value: regions() },
          { field: "canal", op: "eq", value: 1 },
        ],
        1,
      );
      const answer = await ask(
        { measures, by, filters },
        { setup: BY_REGION, subject: holding([region]) },
      );
      expectSame(
        got(answer, by.length),
        expected(rows, measures, by, filters, A),
        `caso ${i} ${JSON.stringify({ measures, by, filters })}`,
      );
    }
  });

  it("sin valor en el atributo no llega ninguna fila, y con el comodín, todas", async () => {
    const question = { measures: ["venta"], by: [{ dimension: "tienda" }] };
    const nobody = await ask(question, { setup: BY_REGION, subject: holding([]) });
    expect(nobody.rows).toEqual([]);
    const all = await ask(question, { setup: BY_REGION, subject: holding("all") });
    expectSame(got(all, 1), expected(lines(), ["venta"], question.by, [], A));
    expect(all.notices).not.toContainEqual(expect.objectContaining({ code: "restricted" }));
  });

  it("lo que no se puede limitar se niega, salvo que se haya declarado abierto", async () => {
    const question = { measures: ["venta", "presupuesto"] };
    const closed = await ask(question, { setup: BY_REGION, subject: holding([mine()]) });
    expect(closed.rows[0]?.[1]).toBeNull();
    expect(closed.notices).toContainEqual({ code: "restricted", measure: "presupuesto" });
    const open = model(A, (m) => {
      m.openTables = [{ table: "presupuestos", attribute: "region" }];
    });
    const answer = await ask(question, {
      model: open,
      setup: BY_REGION,
      subject: holding([mine()]),
    });
    const whole = data.records("presupuestos").reduce((n, row) => n + cents(row.importe), 0);
    expect(cents(answer.rows[0]?.[1])).toBe(whole);
  });

  it("elegir otra relación nunca muestra más: se exigen las dos", async () => {
    // The lines say one store and their sale another: only what both let be seen passes.
    const moved = `select venta_id, linea, tipo, canal_id,
        case when linea = 2 then 1 + (tienda_id % 9) else tienda_id end as tienda_id,
        fecha_negocio, variante_id, producto_id, marca_id, unidades, precio_unitario,
        descuento_linea, descuento_boleta, importe_neto, cargado_en from ref.venta_lineas`;
    const setup: Setup = { ...BY_REGION, queries: { venta_lineas: moved } };
    const stores = new Map(data.records("tiendas").map((row) => [row.tienda_id, row.region]));
    const sales = new Map(data.records("ventas").map((row) => [row.venta_id, row.tienda_id]));
    const wanted = data
      .records("venta_lineas")
      .filter((row) => {
        const own =
          row.linea === 2 ? 1 + ((row.tienda_id as number) % 9) : (row.tienda_id as number);
        const through = sales.get(row.venta_id) as number;
        return stores.get(own) === mine() && stores.get(through) === mine();
      })
      .reduce((n, row) => n + cents(row.importe_neto), 0);
    const answer = await ask(
      { measures: ["venta"], by: [{ dimension: "tienda" }], relations: ["venta_tienda"] },
      { setup, subject: holding([mine()]) },
    );
    expect(answer.rows.reduce((n, row) => n + cents(row[1]), 0)).toBe(wanted);
  });

  it("una columna oculta no existe y una sensible llega vacía", async () => {
    const hidden: Setup = {
      policies: { marcas: { rows: [], columns: [{ column: "nombre", class: "hidden" }] } },
    };
    expect(
      await reasonOf(ask({ measures: ["venta"], by: [{ dimension: "marca" }] }, { setup: hidden })),
    ).toBe("unknown_name");
    const sensitive: Setup = {
      policies: { clientes: { rows: [], columns: [{ column: "nombre", class: "sensitive" }] } },
    };
    const subject = { grants: new Map(), seesSensitive: false };
    const answer = await ask(
      { measures: ["venta"], by: [{ dimension: "cliente" }] },
      { setup: sensitive, subject },
    );
    expect(answer.columns[0]?.masked).toBe(true);
    expect(answer.rows).toHaveLength(1);
    expect(answer.rows[0]?.[0]).toBeNull();
    const filtered = ask(
      { measures: ["venta"], filters: [{ field: "cliente", op: "eq", value: "x" }] },
      { setup: sensitive, subject },
    );
    await expect(filtered).rejects.toMatchObject({ details: { problem: "field_masked" } });
  });

  it("las dos puntas de una relación llevan la clase más estricta", async () => {
    const the = model(A, (m) => {
      m.dimensions.numero_cliente = { table: "ventas", column: "cliente_id" };
    });
    const setup: Setup = {
      policies: {
        clientes: { rows: [], columns: [{ column: "cliente_id", class: "sensitive" }] },
      },
    };
    const subject = { grants: new Map(), seesSensitive: false };
    const answer = await ask(
      { measures: ["venta"], by: [{ dimension: "numero_cliente" }] },
      { model: the, setup, subject },
    );
    expect(answer.columns[0]?.masked).toBe(true);
    expect(answer.rows).toEqual([[null, expect.anything()]]);
  });

  it("quien no ve la fecha tampoco la ve por el calendario", async () => {
    const the = model(A, (m) => {
      m.dimensions.dia = { table: "calendario", column: "fecha" };
    });
    const closed = (kind: "sensitive" | "hidden"): Setup => ({
      policies: { venta_lineas: { rows: [], columns: [{ column: "fecha_negocio", class: kind }] } },
    });
    const subject = { grants: new Map(), seesSensitive: false };
    const by = [{ dimension: "dia" }];
    const setup = closed("sensitive");
    const answer = await ask({ measures: ["venta"], by }, { model: the, setup, subject });
    expect(answer.columns[0]?.masked).toBe(true);
    expect(answer.rows).toEqual([[null, expect.anything()]]);
    const filters = [{ field: "dia", op: "eq" as const, value: "2026-08-01" }];
    await expect(
      ask({ measures: ["venta"], filters }, { model: the, setup, subject }),
    ).rejects.toMatchObject({ details: { problem: "field_masked" } });
    await expect(
      ask({ measures: ["venta"], by }, { model: the, setup: closed("hidden"), subject }),
    ).rejects.toMatchObject({ details: { reason: "unknown_name" } });
    // And the other way around: the date is seen, but not that datum of the calendar.
    const level = await ask(
      { measures: ["venta"], by: [{ dimension: "fecha", level: "periodo_comercial" }] },
      {
        model: the,
        setup: {
          policies: {
            calendario: {
              rows: [],
              columns: [{ column: "periodo_comercial", class: "sensitive" }],
            },
          },
        },
        subject,
      },
    );
    expect(level.columns[0]?.masked).toBe(true);
    expect(level.rows).toEqual([[null, expect.anything()]]);
    // With permission, the cut goes on.
    const open = await ask({ measures: ["venta"], by }, { model: the, setup });
    expect(open.rows.length).toBeGreaterThan(1);
  });

  it("una medida sobre una columna sensible no se entrega", async () => {
    const setup: Setup = {
      policies: {
        venta_lineas: { rows: [], columns: [{ column: "importe_neto", class: "sensitive" }] },
      },
    };
    const subject = { grants: new Map(), seesSensitive: false };
    const answer = await ask({ measures: ["venta", "unidades"] }, { setup, subject });
    expect(answer.rows[0]?.[0]).toBeNull();
    expect(answer.notices).toContainEqual({ code: "restricted", measure: "venta" });
  });

  it("en una foto el día es el mismo para todos y las filas, las propias", async () => {
    const answer = await ask(stockQuestion, { setup: BY_REGION, subject: holding([mine()]) });
    const rows = stock();
    expectSame(
      stockFound(answer),
      stockByMonth(
        rows,
        rows.map((row) => row.day),
        mine(),
      ),
    );
  });

  it("el filtro va dentro de la sentencia y sus valores, como parámetros", async () => {
    await ask({ measures: ["venta"] }, { setup: BY_REGION, subject: holding([mine()]) });
    const [statement] = statements.slice(-1);
    expect(statement?.governed).toBe(true);
    expect(statement?.access?.rows.kind).toBe("filtered");
    expect(statement?.query.sql).not.toContain(mine());
    expect(statement?.query.params.map((param) => param.value)).toContain(mine());
  });
});

it("una consulta con sus propios parámetros convive con las marcas del motor", async () => {
  const setup: Setup = {
    queries: { venta_lineas: "select * from ref.venta_lineas where unidades >= {{minimo}}" },
  };
  const answer = await ask(
    {
      measures: ["venta"],
      by: [{ dimension: "region" }],
      filters: [{ field: "canal", op: "eq", value: 1 }],
    },
    { setup },
  );
  expectSame(
    got(answer, 1),
    expected(
      lines().filter((row) => row.unidades >= 0),
      ["venta"],
      [{ dimension: "region" }],
      [{ field: "canal", op: "eq", value: 1 }],
      A,
    ),
  );
});

/** Runs on the test database, outside the engine. */
const write = async (text: string) => (await t.db.$client.query(text)).rows;

/** Runs `text` only once, just before statement number `nth` that has `mark`. */
function beforeSum(text: string, nth = 1, mark = "SUM(") {
  let seen = 0;
  return async (statement: ModelStatement) => {
    if (!statement.query.sql.includes(mark)) return;
    seen += 1;
    if (seen === nth) await write(text);
  };
}

/** A table of the test's own, with the rows of `ref.<from>` that meet `where`. */
async function copyOf(from: TableName, name: string, where: string) {
  await write(`drop table if exists ref.${name}`);
  await write(`create table ref.${name} as select * from ref.${from} where ${where}`);
  return `select * from ref.${name} -- copia`;
}

describe("datos que llegan mientras se calcula", () => {
  /** One more day of inventory, equal to the last. */
  const nextPhoto = `insert into ref.inv_nuevo
    select (select max(fecha) from ref.inv_nuevo) + 1, tienda_id, variante_id, existencias, cargado_en
    from ref.inv_nuevo where fecha = (select max(fecha) from ref.inv_nuevo)`;
  const inventory = async (days: number): Promise<Setup> => ({
    queries: {
      inventario: await copyOf(
        "inventario",
        "inv_nuevo",
        `fecha < (select min(fecha) + ${days} from ref.inventario)`,
      ),
    },
  });
  const byDay = async () =>
    (
      await write(
        "select sum(existencias)::int as n from ref.inv_nuevo group by fecha order by fecha",
      )
    ).map((row) => row.n as number);

  it("una foto que llega no se suma con la elegida ni entra en el promedio", async () => {
    for (const [days, measure] of [
      [1, "existencias"],
      [5, "existencias_medias"],
    ] as const) {
      const setup = await inventory(days);
      const rows = await byDay();
      const before =
        measure === "existencias"
          ? must(rows.at(-1))
          : rows.reduce((a, b) => a + b, 0) / rows.length;
      const answer = await ask({ measures: [measure] }, { setup, before: beforeSum(nextPhoto) });
      expect(await byDay()).toHaveLength(days + 1);
      expect(Number(answer.rows[0]?.[0]), measure).toBeCloseTo(before, 6);
    }
  });

  it("la fila del resto sale de la misma foto que las primeras", async () => {
    const setup = await inventory(1);
    const [total] = await byDay();
    const answer = await ask(
      {
        measures: ["existencias"],
        by: [{ dimension: "region" }],
        sort: [{ field: "existencias", direction: "desc" }],
        limit: { count: 1, rest: true },
      },
      { setup, before: beforeSum(nextPhoto, 2) },
    );
    expect(await byDay()).toHaveLength(2);
    expect(answer.rows.reduce((sum, row) => sum + Number(row[1]), 0)).toBe(total);
  });

  it("un pedido de un día nuevo no queda «sin tasa»: se calcula de nuevo", async () => {
    const setup: Setup = {
      queries: {
        pedidos_exterior: await copyOf(
          "pedidos_exterior",
          "ped_nuevo",
          "fecha_local <= (select min(fecha_local) + 30 from ref.pedidos_exterior)",
        ),
      },
    };
    const question = { measures: ["pedidos"], currency: "XAA" };
    const before = await ask(question, { setup });
    const during = await ask(question, {
      setup,
      before: beforeSum(`insert into ref.ped_nuevo
        (pedido_id, sucursal_codigo, vendido_en, fecha_local, hora_local, moneda, unidades, importe, cargado_en)
        select 'nuevo', sucursal_codigo, vendido_en, (select max(fecha_local) + 3 from ref.ped_nuevo),
          hora_local, 'XQB', 1, 1000000, cargado_en from ref.ped_nuevo limit 1`),
    });
    expect(during.rows).toEqual((await ask(question, { setup })).rows);
    expect(Number(during.rows[0]?.[0])).toBeGreaterThan(Number(before.rows[0]?.[0]));
    expect(during.notices.filter((one) => one.code === "rate_missing")).toEqual([]);
  });

  it("con una vigencia contra un momento, una venta nueva no cae en «sin dato»", async () => {
    const setup: Setup = {
      queries: {
        ventas: await copyOf(
          "ventas",
          "ven_nueva",
          "vendido_en < (select min(vendido_en) + interval '30 days' from ref.ventas)",
        ),
      },
    };
    const the = model(A, (m) => {
      m.relations.venta_cadena = {
        ...relation("ventas", "asignaciones", [["tienda_id", "tienda_id"]]),
        validity: {
          since: "desde",
          until: "hasta",
          kind: "local",
          at: { column: "vendido_en", kind: "instant" },
        },
      };
    });
    const question = { measures: ["boletas_total"], by: [{ dimension: "cadena" }] };
    const during = await ask(question, {
      model: the,
      setup,
      before: beforeSum(`insert into ref.ven_nueva
        (venta_id, tienda_id, cliente_id, vendido_en, fecha_negocio, total)
        select 'nueva', tienda_id, cliente_id, (select max(vendido_en) + interval '5 days' from ref.ven_nueva),
          (select max(fecha_negocio) + 5 from ref.ven_nueva), 1000000 from ref.ven_nueva limit 1`),
    });
    expect(during.rows).toEqual((await ask(question, { model: the, setup })).rows);
  });

  it("una vigencia recorrida al revés da lo mismo, también con filas nuevas", async () => {
    // One sale per store, and the assignment valid at that moment finds it.
    const copy = await copyOf(
      "ventas",
      "ven_una",
      "venta_id in (select distinct on (tienda_id) venta_id from ref.ventas where tienda_id = 1 order by tienda_id, vendido_en)",
    );
    const setup: Setup = { queries: { ventas: copy } };
    const the = model(A, (m) => {
      m.relations.venta_cadena = {
        ...relation("ventas", "asignaciones", [["tienda_id", "tienda_id"]]),
        cardinality: "one_to_one",
        validity: {
          since: "desde",
          until: "hasta",
          kind: "local",
          at: { column: "vendido_en", kind: "instant" },
        },
      };
      // With the way round, the sale is also reached through the assignment: the direct one rules.
      must(m.relations.linea_venta).default = true;
      m.dimensions.venta_de_tienda = { table: "ventas", column: "venta_id" };
      m.measures.asignadas = {
        table: "asignaciones",
        value: { kind: "aggregate", agg: "count_rows" },
      };
    });
    const question = { measures: ["asignadas"], by: [{ dimension: "venta_de_tienda" }] };
    const byHand = async () => {
      const sales = await write("select venta_id, tienda_id, vendido_en from ref.ven_una");
      const out = new Map<string | null, number>();
      for (const row of data.records("tiendas_cadena")) {
        const found = sales.find((sale) => {
          const day = dayOfInstant((sale.vendido_en as Date).toISOString(), A.zone);
          return (
            sale.tienda_id === row.tienda_id &&
            (row.desde as string) <= day &&
            (row.hasta === null || (row.hasta as string) >= day)
          );
        });
        const key = (found?.venta_id as string | undefined) ?? null;
        out.set(key, (out.get(key) ?? 0) + 1);
      }
      return out;
    };
    const during = await ask(question, {
      model: the,
      setup,
      before: beforeSum(
        `insert into ref.ven_una (venta_id, tienda_id, vendido_en, fecha_negocio, total)
        select 'otra', 2, (select max(vendido_en) + interval '40 days' from ref.ven_una),
          (select max(fecha_negocio) + 40 from ref.ven_una), 1 from ref.ven_una limit 1`,
        1,
        // This measure counts rows: the statement that joins them is the one to reach.
        "LEFT JOIN",
      ),
    });
    const wanted = await byHand();
    expect([...wanted.keys()]).toContain("otra");
    expect(new Map(during.rows.map((row) => [row[0], Number(row[1])]))).toEqual(wanted);
  });
});

describe("bordes", () => {
  it("la foto por hora se convierte con la tasa del día en la zona del modelo", async () => {
    // 20:00 UTC of the 1st is 01:30 of the 2nd in that zone.
    const setup: Setup = {
      queries: {
        pedidos_exterior: `select 'p' as pedido_id, 'x' as sucursal_codigo,
          timestamptz '2026-08-01T20:00:00Z' as vendido_en, date '2026-08-02' as fecha_local,
          0 as hora_local, 'XQB' as moneda, cast(null as text) as producto_codigo, 1 as unidades,
          numeric '100' as importe, timestamptz '2026-08-02T00:00:00Z' as cargado_en -- uno`,
        tipos_cambio: `select date '2026-08-01' as fecha, 'XQB' as moneda, numeric '2' as por_unidad
          union all select date '2026-08-02', 'XQB', numeric '3' -- dos`,
      },
    };
    const the = model(B, (m) => {
      m.tables.pedidos = {
        kind: "snapshot",
        datasetId: idOf("pedidos_exterior"),
        key: ["pedido_id"],
        date: { column: "vendido_en", kind: "instant", grain: "hour" },
        gaps: "none",
      };
      must(m.measures.pedidos).overTime = "last";
    });
    const answer = await ask({ measures: ["pedidos"], currency: "XAA" }, { model: the, setup });
    expect(Number(answer.rows[0]?.[0])).toBe(300);
    expect(answer.notices.map((one) => one.code)).toEqual(["photo_date"]);
  });

  it("un promedio de fotos no informa lo que falta sumando días", async () => {
    const setup: Setup = {
      queries: {
        pedidos_exterior: `select p as pedido_id, 'x' as sucursal_codigo, m as vendido_en,
          cast(m as date) as fecha_local, 0 as hora_local, 'XZZ' as moneda,
          cast(null as text) as producto_codigo, 1 as unidades, numeric '50' as importe, m as cargado_en
          from (values ('p', timestamptz '2026-08-01T10:00:00Z'), ('p', timestamptz '2026-08-02T10:00:00Z')) as v(p, m) -- dos`,
      },
    };
    const the = model(A, (m) => {
      m.tables.pedidos = {
        kind: "snapshot",
        datasetId: idOf("pedidos_exterior"),
        key: ["pedido_id"],
        date: { column: "vendido_en", kind: "instant", grain: "day" },
        gaps: "none",
      };
      must(m.measures.pedidos).overTime = "average";
    });
    const answer = await ask({ measures: ["pedidos"], currency: "XAA" }, { model: the, setup });
    expect(answer.notices).toContainEqual({
      code: "rate_missing",
      measure: "pedidos",
      currency: "XZZ",
      rows: 2,
      amount: null,
    });
  });

  it("una tabla sin ninguna fila no rompe los cortes por fecha", async () => {
    const none = async (from: TableName) => copyOf(from, `${from}_vacia`, "false");
    const setup: Setup = {
      queries: {
        presupuestos: await none("presupuestos"),
        inventario: await none("inventario"),
        pedidos_exterior: await none("pedidos_exterior"),
        ventas: await none("ventas"),
      },
    };
    const byMonth = [{ dimension: "fecha", level: "month" }];
    const answer = await ask({ measures: ["venta", "presupuesto"], by: byMonth }, { setup });
    expect(answer.rows.length).toBeGreaterThan(0);
    expect(answer.rows.every((row) => row[1] !== null && row[2] === null)).toBe(true);
    for (const question of [
      { measures: ["pedidos"], by: byMonth, currency: "XAA" },
      { measures: ["existencias", "existencias_medias"], by: byMonth },
      { measures: ["boletas_total"], by: byMonth, relations: ["momento"] },
    ]) {
      expect((await ask(question, { setup })).rows).toEqual([]);
    }
  });

  it("un promedio en el tiempo de un sí o no se niega", async () => {
    const the = model(A, (m) => {
      m.measures.hubo = {
        table: "inventario",
        value: { kind: "aggregate", agg: "max", column: "hay" },
        overTime: "average",
      };
    });
    const setup: Setup = {
      queries: { inventario: "select *, existencias > 0 as hay from ref.inventario -- hay" },
      extra: {
        inventario: [
          {
            name: "hay",
            type: "boolean",
            label: null,
            format: null,
            decimals: null,
            currency: null,
            unit: null,
            role: "dimension",
          },
        ],
      },
    };
    expect(await reasonOf(ask({ measures: ["hubo"] }, { model: the, setup }))).toBe(
      "not_additive_over_time",
    );
  });

  it("a quien no ve la fecha de la foto ningún aviso se la dice", async () => {
    const setup: Setup = {
      queries: {
        inventario: `select * from ref.inventario
          where not (fecha = (select max(fecha) from ref.inventario) and tienda_id = 2) -- falta una`,
      },
      policies: { inventario: { rows: [], columns: [{ column: "fecha", class: "sensitive" }] } },
    };
    const subject = { grants: new Map(), seesSensitive: false };
    const answer = await ask({ measures: ["existencias"] }, { setup, subject });
    expect(answer.rows).toHaveLength(1);
    expect(answer.notices).toEqual([]);
  });

  it("y si corta por ella, la columna llega vacía con la cifra de siempre", async () => {
    const setup: Setup = {
      policies: { inventario: { rows: [], columns: [{ column: "fecha", class: "sensitive" }] } },
    };
    const subject = { grants: new Map(), seesSensitive: false };
    for (const measure of ["existencias", "iniciales", "existencias_medias", "variantes"]) {
      const whole = await ask({ measures: [measure] }, { setup, subject });
      expect(whole.rows).toEqual([[expect.anything()]]);
      for (const level of ["day", "month", "periodo_comercial"]) {
        const by = [{ dimension: "fecha", level }];
        const answer = await ask({ measures: [measure], by }, { setup, subject });
        expect(answer.columns[0]?.masked, `${measure} ${level}`).toBe(true);
        expect(answer.rows, `${measure} ${level}`).toEqual([[null, whole.rows[0]?.[0]]]);
        expect(answer.notices, `${measure} ${level}`).toEqual([]);
      }
      // With another cut it does see, each line is the usual one.
      const by = [{ dimension: "tienda" }];
      const stores = await ask({ measures: [measure], by }, { setup, subject });
      const both = await ask(
        { measures: [measure], by: [{ dimension: "fecha", level: "month" }, ...by] },
        { setup, subject },
      );
      expect(both.rows).toEqual(stores.rows.map((row) => [null, ...row]));
    }
  });
});

// ── Measures by formula (ADR 0251) ─────────────────────────────────────────────────────

type FormulaMeasure = Extract<DataModel["measures"][string], { value: { kind: "formula" } }>;

function formulaMeasure(
  text: string,
  {
    currency,
    ...rest
  }: Omit<FormulaMeasure, "value"> & { currency?: FormulaMeasure["value"]["currency"] } = {},
): FormulaMeasure {
  const parsed = parseFormula(text, { kind: "model" });
  if (!parsed.ok) throw new Error(`${text}: ${JSON.stringify(parsed.problem)}`);
  const value = { kind: "formula" as const, formula: parsed.formula };
  return { ...rest, value: currency === undefined ? value : { ...value, currency } };
}

/** The usual model with these extra measures. */
const withFormulas = (
  measures: Record<string, string | FormulaMeasure>,
  config: Config = A,
  change: (model: DataModel) => void = () => {},
) =>
  model(config, (m) => {
    for (const [name, one] of Object.entries(measures)) {
      m.measures[name] = typeof one === "string" ? formulaMeasure(one) : one;
    }
    change(m);
  });

/** A line with the extra things formulas read. */
interface Detail extends Line {
  price: number;
  discount: number;
}
function details(): Detail[] {
  const raw = data.records("venta_lineas");
  return lines().map((line, i) => {
    const row = must(raw[i]);
    return {
      ...line,
      price: cents(row.precio_unitario),
      discount: cents(row.descuento_linea) + cents(row.descuento_boleta),
    };
  });
}

const total = <T>(rows: readonly T[], of: (row: T) => number) =>
  rows.reduce((sum, row) => sum + of(row), 0);
const ratio = (a: number, b: number) => (b === 0 ? null : a / b);

describe("medidas por fórmula", () => {
  /** Budgets write the brand their own way: here, with the name it has in `marcas`. */
  const brandOf = () => {
    const names = data.records("marcas").map((row) => row.nombre as string);
    const letters = (text: string) =>
      text
        .normalize("NFD")
        .replace(/[^a-z]/giu, "")
        .toLowerCase();
    return (written: unknown) =>
      must(names.find((name) => letters(name).startsWith(letters(String(written)).slice(0, 4))));
  };
  const matched = (): NonNullable<Setup["queries"]> => {
    const written = [...new Set(data.records("presupuestos").map((row) => String(row.marca)))];
    const cases = written.map((one) => `when '${one}' then '${brandOf()(one)}'`).join(" ");
    return {
      presupuestos: `select mes, cadena, case marca ${cases} end as marca, importe, unidades,
        cargado_en from ref.presupuestos`,
    };
  };

  const weekends = () =>
    new Set(
      data
        .records("calendario")
        .flatMap((row) => (Number(row.dia_semana) > 5 ? [row.fecha as string] : [])),
    );
  const north = () => must(regions()[0]);
  const texts = (): Record<string, string> => ({
    bruto: "SUM([lineas].[unidades] * [lineas].[precio_unitario])",
    por_boleta: "[venta] / [boletas]",
    descontado: "SUM([lineas].[descuento_linea] + [lineas].[descuento_boleta]) / [bruto]",
    varias: "COUNTROWS([lineas], [lineas].[unidades] > 1)",
    del_norte: `SUM([lineas].[unidades], [tiendas].[region] = "${north()}")`,
    participacion: "[venta] / TOTAL([venta])",
    en_la_region: "[venta] / TOTAL([venta], [region])",
    del_promedio: "[promedio] / TOTAL([promedio])",
    por_unidad: "AVERAGE([lineas].[importe_neto] / [lineas].[unidades])",
    si_vende: "IF([lineas] > 3, [unidades], 0 - [lineas])",
    en_finde: "SUM([lineas].[unidades], [calendario].[dia_semana] > 5)",
  });
  type Reference = (
    rows: readonly Detail[],
    /** The rows of the question, without the cut: all, or those sharing the region. */
    all: readonly Detail[],
    region: readonly Detail[],
  ) => number | null;
  const gross = (rows: readonly Detail[]) => total(rows, (row) => row.unidades * row.price) / 100;
  const net = (rows: readonly Detail[]) => total(rows, (row) => row.cents) / 100;
  const REFERENCE: Record<string, Reference> = {
    bruto: gross,
    por_boleta: (rows) => ratio(net(rows), new Set(rows.map((row) => row.venta_id)).size),
    descontado: (rows) => ratio(total(rows, (row) => row.discount) / 100, gross(rows)),
    varias: (rows) => rows.filter((row) => row.unidades > 1).length,
    del_norte: (rows) => {
      const those = rows.filter((row) => row.region === north());
      return those.length === 0 ? null : total(those, (row) => row.unidades);
    },
    participacion: (rows, all) => ratio(net(rows), net(all)),
    en_la_region: (rows, _, region) => ratio(net(rows), net(region)),
    del_promedio: (rows, all) => ratio(net(rows) / rows.length, net(all) / all.length),
    por_unidad: (rows) => {
      const some = rows.filter((row) => row.unidades !== 0);
      return some.length === 0
        ? null
        : total(some, (row) => row.cents / row.unidades) / 100 / some.length;
    },
    si_vende: (rows) => (rows.length > 3 ? total(rows, (row) => row.unidades) : -rows.length),
    en_finde: (rows) => {
      const those = rows.filter((row) => weekends().has(row.day));
      return those.length === 0 ? null : total(those, (row) => row.unidades);
    },
  };

  /** The same as `expected`, with formulas. */
  function wantedOf(
    rows: readonly Detail[],
    measures: readonly string[],
    by: readonly Cut[],
    filters: readonly Filter[],
    config: Config,
  ) {
    const kept = rows.filter((row) => filters.every((one) => passes(row, one, config, false)));
    const groups = new Map<string, Detail[]>();
    for (const row of kept) {
      const key = JSON.stringify(by.map((cut) => cutOf(row, cut, config, false)));
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const byRegion = by.some((cut) => cut.dimension === "region");
    return new Map(
      [...groups].map(([key, list]) => {
        const region = byRegion ? kept.filter((row) => row.region === list[0]?.region) : kept;
        return [key, measures.map((name) => must(REFERENCE[name])(list, kept, region))];
      }),
    );
  }
  const found = (answer: DataModelAnswer, cuts: number) =>
    new Map(
      answer.rows.map((row) => [
        JSON.stringify(row.slice(0, cuts)),
        row.slice(cuts).map((value) => (value === null ? null : Number(value))),
      ]),
    );

  const cases = async (config: Config, seed: number, options: Ask = {}, only?: string) => {
    const dice = random(seed);
    const all = details().filter((row) => only === undefined || row.region === only);
    const the = withFormulas(texts(), config);
    let compared = 0;
    for (let i = 0; i < 50; i += 1) {
      const measures = dice.some(Object.keys(REFERENCE), 4);
      if (measures.length === 0) measures.push("participacion");
      const by: Cut[] = dice
        .some(["region", "tienda", "marca", "cadena", "canal", "fecha"], 3)
        .map((dimension) =>
          dimension === "fecha"
            ? { dimension, level: dice.pick(["week", "month", "quarter"]) }
            : { dimension },
        );
      if (by.length === 0) by.push({ dimension: "region" });
      const filters = dice.some<Filter>(
        [
          { field: "region", op: "ne", value: dice.pick(regions()) },
          { field: "fecha", op: "between", value: ["2026-08-10", "2026-09-05"] },
          { field: "canal", op: "eq", value: 1 },
        ],
        2,
      );
      const question = { measures, by, filters };
      const answer = await ask(question, { ...options, model: the });
      const wanted = wantedOf(all, measures, by, filters, config);
      compared += wanted.size;
      expectSame(found(answer, by.length), wanted, `caso ${i} ${JSON.stringify(question)}`);
    }
    expect(compared).toBeGreaterThan(only === undefined ? 300 : 200);
  };

  it("dan lo mismo que la cuenta a mano", { timeout: 300_000 }, async () => {
    await cases(A, 31);
  });
  it("con otra zona y otra semana dan lo suyo", { timeout: 300_000 }, async () => {
    await cases(B, 37);
  });
  it("con una política, nada de lo que no se ve entra, tampoco en un TOTAL", {
    timeout: 300_000,
  }, async () => {
    const region = north();
    await cases(A, 41, { setup: BY_REGION, subject: holding([region]) }, region);
  });

  it("una medida y su fórmula salen de las mismas sentencias", async () => {
    const the = withFormulas(texts());
    const by = [{ dimension: "marca" }];
    await ask({ measures: ["venta", "boletas"], by }, { model: the });
    const before = statements.length;
    await ask({ measures: ["venta", "boletas", "por_boleta"], by }, { model: the });
    expect(statements.length).toBe(before);
  });

  describe("the measures of the page a question brings (ADR 0390)", () => {
    it("give the same as those formulas declared in the model, also one that uses another", async () => {
      const written: Record<string, string> = { ...texts(), double: "[por_boleta] * 2" };
      const by = [{ dimension: "marca" }];
      const declared = await ask(
        { measures: Object.keys(written), by },
        { model: withFormulas(written) },
      );
      // In the page every one has its own name, and names the others by it.
      const own = (name: string) => `_${name}`;
      const renamed = (text: string) =>
        Object.keys(written).reduce(
          (all, name) => all.replaceAll(`[${name}]`, `[${own(name)}]`),
          text,
        );
      const columns = Object.fromEntries(
        Object.entries(written).map(([name, text]) => {
          const { kind, formula } = formulaMeasure(renamed(text)).value;
          return [own(name), { kind, label: name, formula }];
        }),
      );
      const brought = await ask({ columns, measures: Object.keys(columns), by });
      const sorted = (rows: DataModelAnswer["rows"]) =>
        [...rows].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      expect(brought.rows.length).toBeGreaterThan(1);
      expect(sorted(brought.rows)).toEqual(sorted(declared.rows));
      expect(brought.columns.map(({ type, currency }) => [type, currency])).toEqual(
        declared.columns.map(({ type, currency }) => [type, currency]),
      );
    });

    it("a snapshot is put together over time as the measure says", async () => {
      const by = [{ dimension: "tienda" }];
      const { kind, formula } = formulaMeasure("SUM([inventario].[existencias])").value;
      const stock = { kind, label: "Stock", formula };
      const brought = await ask({
        columns: { _stock: { ...stock, overTime: "last" } },
        measures: ["_stock"],
        by,
      });
      const declared = await ask({ measures: STOCK.slice(0, 1), by });
      expect(new Set(brought.rows.map(String))).toEqual(new Set(declared.rows.map(String)));
      expect(await reasonOf(ask({ columns: { _stock: stock }, measures: ["_stock"] }))).toBe(
        "over_time_required",
      );
    });
  });

  it("una fórmula que solo pide un total sale en cada fila", async () => {
    const the = withFormulas({ de_todos: "TOTAL([venta])" });
    const answer = await ask(
      { measures: ["de_todos"], by: [{ dimension: "marca" }] },
      { model: the },
    );
    expect(new Set(answer.rows.map((row) => row[0])).size).toBe(
      new Set(lines().map((row) => row.marca)).size,
    );
    expect(new Set(answer.rows.map((row) => Number(row[1])))).toEqual(new Set([net(details())]));
  });

  it("se ordena por una fórmula, y la fila del resto se calcula desde el detalle", async () => {
    const measures = ["por_boleta", "participacion", "en_la_region", "descontado"];
    const answer = await ask(
      {
        measures,
        by: [{ dimension: "tienda" }],
        sort: [{ field: "por_boleta", direction: "desc" }],
        limit: { count: 3, rest: true },
      },
      { model: withFormulas(texts()) },
    );
    const all = details();
    const ordered = [...wantedOf(all, measures, [{ dimension: "tienda" }], [], A)].sort(
      (a, b) => (b[1][0] ?? 0) - (a[1][0] ?? 0),
    );
    const top = ordered.slice(0, 3).map(([key]) => JSON.parse(key)[0] as string);
    expect(answer.rows.slice(0, 3).map((row) => row[0])).toEqual(top);
    const others = all.filter((row) => !top.includes(row.tienda as string));
    const rest = must(answer.rows[3]);
    measures.forEach((name, i) => {
      const wanted = must(must(REFERENCE[name])(others, all, all));
      expect(Number(rest[i + 1]), name).toBeCloseTo(wanted, 9);
    });
  });

  describe("dos tablas de hechos", () => {
    const the = () =>
      withFormulas({
        cumplimiento: "[venta] / [presupuesto]",
        del_plan: "[venta] / TOTAL([presupuesto])",
      });
    it("cada una se agrega sola y se dividen los totales", async () => {
      const answer = await ask(
        { measures: ["cumplimiento", "del_plan"], by: [{ dimension: "marca" }] },
        { model: the(), setup: { queries: matched() } },
      );
      const budget = (brand?: string) =>
        total(
          data
            .records("presupuestos")
            .filter((row) => brand === undefined || brandOf()(row.marca) === brand),
          (row) => cents(row.importe),
        );
      expect(answer.rows.length).toBeGreaterThan(3);
      for (const [brand, done, share] of answer.rows) {
        const sold = total(
          lines().filter((row) => row.marca === brand),
          (row) => row.cents,
        );
        expect(Number(done)).toBeCloseTo(must(ratio(sold, budget(brand as string))), 9);
        expect(Number(share)).toBeCloseTo(must(ratio(sold, budget())), 9);
      }
    });
    it("si una no llega a ese corte la medida tampoco, salvo que solo pida su total", async () => {
      const answer = await ask(
        { measures: ["cumplimiento", "del_plan"], by: [{ dimension: "tienda" }] },
        { model: the() },
      );
      expect(answer.rows.every((row) => row[1] === null && row[2] !== null)).toBe(true);
      expect(answer.notices).toContainEqual({
        code: "measure_not_available",
        measure: "cumplimiento",
        reason: "grain_not_available",
        name: "tienda",
      });
    });
  });

  describe("el acumulado", () => {
    const texts = {
      razon: "[venta] / [boletas]",
      va: "RUNNING([venta])",
      cuantas: "RUNNING([boletas])",
      razones: "RUNNING([venta] / [boletas])",
      curva: "RUNNING([venta]) / TOTAL([venta])",
      partes: "RUNNING([venta] / TOTAL([venta]))",
      doble: "RUNNING(RUNNING([venta]))",
      mezcla: "[venta] / RUNNING([venta])",
      usada: "[va] / 2",
    };
    const the = () => withFormulas(texts);
    const names = ["venta", "boletas", ...Object.keys(texts)];

    /** Each running total, against its addends in the same response. */
    const check = (answer: DataModelAnswer, whole: number): void => {
      const at = (name: string) => answer.columns.findIndex((one) => one.name === name);
      const sums = { venta: 0, boletas: 0, razon: 0, va: 0 };
      answer.rows.forEach((row, i) => {
        const of = (name: string) => Number(row[at(name)] ?? 0);
        sums.venta += of("venta");
        sums.boletas += of("boletas");
        sums.razon += of("razon");
        sums.va += sums.venta;
        const wanted: Record<string, number> = {
          va: sums.venta,
          cuantas: sums.boletas,
          razones: sums.razon,
          curva: sums.venta / whole,
          partes: sums.venta / whole,
          doble: sums.va,
          mezcla: of("venta") / sums.venta,
          usada: sums.venta / 2,
        };
        for (const [name, value] of Object.entries(wanted)) {
          expect(of(name) / value, `${name}, fila ${i}`).toBeCloseTo(1, 9);
        }
      });
    };

    it("suma las filas como quedaron, con el orden, el corte y la fila del resto", async () => {
      const whole = net(details());
      const month = { dimension: "fecha", level: "month" };
      const byDay = { dimension: "fecha", level: "day" };
      const store = { dimension: "tienda" };
      const best = [{ field: "venta", direction: "desc" as const }];
      const questions: { limit?: { count: number; rest: boolean }; [key: string]: unknown }[] = [
        {},
        { by: [month] },
        { by: [byDay] },
        { by: [store, month] },
        { by: [month], sort: [{ field: "fecha", direction: "desc" }] },
        { by: [store], sort: best },
        { by: [store], sort: best, limit: { count: 3, rest: false } },
        { by: [store], sort: best, limit: { count: 3, rest: true } },
      ];
      for (const question of questions) {
        const answer = await ask({ measures: names, ...question }, { model: the() });
        expect(answer.rows.length).toBeGreaterThan(0);
        // Only the sales of a store that is not in its table.
        expect(answer.notices.filter((one) => one.code !== "unmatched_rows")).toEqual([]);
        check(answer, whole);
        const last = answer.rows.at(-1);
        // With all the rows, or with that of the rest, the curve ends exactly at one.
        if (question.limit?.rest !== false) {
          for (const name of ["curva", "partes"]) {
            const column = answer.columns.findIndex((one) => one.name === name);
            expect(last?.[column], name).toBe(1);
          }
        }
      }
    });

    it("no se ordena por él, ni por lo que sale de él", async () => {
      for (const field of ["va", "usada"]) {
        await expect(
          ask(
            {
              measures: [field],
              by: [{ dimension: "tienda" }],
              sort: [{ field, direction: "desc" }],
            },
            { model: the() },
          ),
        ).rejects.toMatchObject({ details: { reason: "sort_by_running" } });
      }
    });

    it("una fila sin dato no suma: antes del primero va vacío, y después sigue", async () => {
      const model = withFormulas({
        solo: `SUM([lineas].[importe_neto], [lineas].[unidades] > 1)`,
        va: `RUNNING(SUM([lineas].[importe_neto], [lineas].[unidades] > 1))`,
      });
      const answer = await ask(
        {
          measures: ["solo", "va"],
          by: [{ dimension: "fecha", level: "day" }, { dimension: "tienda" }],
        },
        { model },
      );
      let sum: number | null = null;
      let empty = 0;
      for (const [, , one, running] of answer.rows) {
        if (one === null) empty += 1;
        else sum = (sum ?? 0) + Number(one);
        if (sum === null) expect(running).toBeNull();
        else expect(Number(running)).toBeCloseTo(sum, 6);
      }
      expect(empty).toBeGreaterThan(0);
    });

    it("sin moneda pedida va por moneda, y sigue donde un mes no tuvo filas en esa", async () => {
      const model = withFormulas({
        va: "RUNNING([pedidos])",
        curva: "RUNNING([pedidos]) / TOTAL([pedidos])",
        por_uno: "[pedidos] / COUNTROWS([pedidos])",
        por_unidad: "RUNNING([pedidos] / COUNTROWS([pedidos]))",
      });
      const measures = ["pedidos", "por_uno", "va", "curva", "por_unidad"];
      const answer = await ask({ measures, by: [{ dimension: "fecha", level: "day" }] }, { model });
      const codes = [
        ...new Set(
          answer.columns.flatMap((one) => (one.name === "pedidos" ? (one.currency ?? []) : [])),
        ),
      ];
      expect(codes.length).toBeGreaterThan(2);
      let holes = 0;
      codes.forEach((code, i) => {
        const at = (name: string) => answer.columns.findIndex((one) => one.name === name) + i;
        expect(answer.columns[at("va")]).toMatchObject({ name: "va", currency: code });
        expect(answer.columns[at("curva")]).toMatchObject({ name: "curva", splitCurrency: code });
        const whole = total(answer.rows, (row) => Number(row[at("pedidos")] ?? 0));
        let sum: number | null = null;
        let ratios = 0;
        for (const row of answer.rows) {
          const own = row[at("pedidos")];
          if (own !== null) {
            sum = (sum ?? 0) + Number(own);
            ratios += Number(row[at("por_uno")]);
          } else if (sum !== null) holes += 1;
          if (sum === null) {
            for (const name of ["va", "curva", "por_unidad"]) expect(row[at(name)]).toBeNull();
            continue;
          }
          expect(Number(row[at("va")]) / sum).toBeCloseTo(1, 9);
          expect(Number(row[at("curva")]) / (sum / whole)).toBeCloseTo(1, 9);
          expect(Number(row[at("por_unidad")]) / ratios).toBeCloseTo(1, 9);
        }
      });
      expect(holes).toBeGreaterThan(0);
      expect(answer.notices.filter((one) => one.code === "empty_operands")).toEqual([]);
    });

    it("no suma fotos de fechas distintas, y sí tiendas de una misma foto", async () => {
      const model = withFormulas({
        va: "RUNNING([existencias])",
        curva: "RUNNING([existencias]) / TOTAL([existencias])",
      });
      const month = { dimension: "fecha", level: "month" };
      await expect(ask({ measures: ["va"], by: [month] }, { model })).rejects.toMatchObject({
        details: { reason: "not_additive_over_time" },
      });
      const answer = await ask(
        { measures: ["existencias", "va", "curva"], by: [{ dimension: "tienda" }] },
        { model },
      );
      let sum = 0;
      for (const [, one, running] of answer.rows) {
        sum += Number(one);
        expect(Number(running)).toBe(sum);
      }
      expect(answer.rows.length).toBeGreaterThan(1);
      expect(answer.rows.at(-1)?.[3]).toBe(1);
    });
  });

  describe("el calendario", () => {
    const text = (table: string) => `COUNTROWS([${table}], [calendario].[dia_semana] > 5)`;

    it("se llega a él por la fecha que se pide", async () => {
      const the = withFormulas({ en_finde: text("ventas") });
      const sales = data.records("ventas");
      const count = (day: (row: (typeof sales)[number]) => string) =>
        sales.filter((row) => weekends().has(day(row))).length;
      const own = await ask({ measures: ["en_finde"] }, { model: the });
      const other = await ask({ measures: ["en_finde"], relations: ["momento"] }, { model: the });
      const wanted = [
        count((row) => row.fecha_negocio as string),
        count((row) => dayOfInstant(row.vendido_en as string, A.zone)),
      ];
      expect([own.rows[0]?.[0], other.rows[0]?.[0]]).toEqual(wanted);
      expect(wanted[0]).toBeGreaterThan(0);
    });

    it("también una medida que junta una columna suya", async () => {
      const the = model(A, (m) => {
        m.measures.periodos = {
          table: "lineas",
          value: {
            kind: "aggregate",
            agg: "count_distinct",
            column: "periodo_comercial",
            columnTable: "calendario",
          },
        };
      });
      const periods = new Map(
        data.records("calendario").map((row) => [row.fecha, row.periodo_comercial]),
      );
      const wanted = new Set(lines().map((row) => periods.get(row.day)));
      expect(wanted.size).toBeGreaterThan(1);
      const answer = await ask({ measures: ["periodos"] }, { model: the });
      expect(answer.rows).toEqual([[wanted.size]]);
    });

    it("en una foto, por el día de la foto", async () => {
      const change = (gaps: "none" | "carry") => (m: DataModel) => {
        const table = m.tables.inventario;
        if (table?.kind === "snapshot") table.gaps = gaps;
      };
      const quiet = (gaps: "none" | "carry") =>
        withFormulas(
          {
            entre_semana: formulaMeasure(
              `COUNTROWS([inventario], [calendario].[dia_semana] <= 5)`,
              {
                overTime: "last",
              },
            ),
          },
          A,
          change(gaps),
        );
      const rows = stock();
      const last = must(
        rows
          .map((row) => row.day)
          .sort()
          .at(-1),
      );
      const expected = weekends().has(last) ? 0 : rows.filter((row) => row.day === last).length;
      const none = await ask({ measures: ["entre_semana"] }, { model: quiet("none") });
      expect(none.rows).toEqual([[expected]]);
      const carried = await ask({ measures: ["entre_semana"] }, { model: quiet("carry") });
      expect(Number(carried.rows[0]?.[0])).toBeGreaterThanOrEqual(expected);

      // A date of another table with the same name as the snapshot one is not the snapshot one.
      const opened = withFormulas(
        {
          abiertas: formulaMeasure("COUNTROWS([inventario], YEAR([tiendas].[fecha]) = 2020)", {
            overTime: "last",
          }),
          todas: formulaMeasure("COUNTROWS([inventario])", { overTime: "last" }),
        },
        A,
        (m) => {
          change("carry")(m);
          m.dimensions.apertura = { table: "tiendas", column: "fecha", date: "instant" };
        },
      );
      const setup: Setup = {
        queries: { tiendas: "select *, timestamptz '2020-06-01' as fecha from ref.tiendas" },
        extra: {
          tiendas: [
            {
              name: "fecha",
              type: "datetime",
              label: null,
              format: null,
              decimals: null,
              currency: null,
              unit: null,
              role: "dimension",
            },
          ],
        },
      };
      const both = await ask({ measures: ["abiertas", "todas"] }, { model: opened, setup });
      expect(Number(both.rows[0]?.[0])).toBeGreaterThan(0);
      expect(both.rows[0]?.[0]).toBe(both.rows[0]?.[1]);
    });

    it("si la tabla no dice el día, la medida no sale y las demás sí", async () => {
      const the = withFormulas({ en_finde: text("presupuestos") });
      const answer = await ask({ measures: ["en_finde", "venta"] }, { model: the });
      expect(answer.rows[0]?.[0]).toBeNull();
      expect(Number(answer.rows[0]?.[1])).toBeCloseTo(net(details()), 6);
      expect(answer.notices).toEqual([
        {
          code: "measure_not_available",
          measure: "en_finde",
          reason: "grain_not_available",
          name: "dia_semana",
        },
      ]);
    });

    it.each([
      ["calendario", "dia_semana"],
      // What the calendar says of a day says something of the date.
      ["venta_lineas", "fecha_negocio"],
    ] as const)("quien no ve %s.%s no recibe la medida", async (source, column) => {
      const the = withFormulas({ en_finde: text("lineas") });
      const setup: Setup = {
        policies: { [source]: { rows: [], columns: [{ column, class: "sensitive" }] } },
      };
      const subject = { grants: new Map(), seesSensitive: false };
      const answer = await ask({ measures: ["en_finde", "venta"] }, { model: the, setup, subject });
      expect(answer.rows[0]?.[0]).toBeNull();
      expect(answer.rows[0]?.[1]).not.toBeNull();
      expect(answer.notices).toEqual([{ code: "restricted", measure: "en_finde" }]);
    });
  });

  describe("fotos", () => {
    const stockOf = (text: string, overTime: "last" | "first" | "average") =>
      formulaMeasure(text, { overTime });
    const the = () =>
      withFormulas({
        doble: stockOf("SUM([inventario].[existencias] * 2)", "last"),
        doble_medio: stockOf("SUM([inventario].[existencias] * 2)", "average"),
        con_stock: stockOf("COUNTUNIQUE([inventario].[variante_id])", "average"),
        rotacion: "[unidades] / [doble_medio]",
        parte: "[existencias] / TOTAL([existencias])",
        parte_del_mes: "[existencias] / TOTAL([existencias], [fecha])",
      });

    it("cada resumen se junta en el tiempo como dice su medida", async () => {
      const answer = await ask(
        { ...stockQuestion, measures: ["doble", "doble_medio", "con_stock", "rotacion"] },
        { model: the() },
      );
      const rows = stock();
      const wanted = stockByMonth(
        rows,
        rows.map((row) => row.day),
      );
      const sold = expected(lines(), ["unidades"], stockQuestion.by, [], A);
      const got = stockFound(answer);
      expect(wanted.size).toBeGreaterThan(5);
      for (const [key, [last, , mean, variants]] of wanted) {
        const [double, average, count, turns] = must(got.get(key));
        expect(double).toBe(last === null ? null : must(last) * 2);
        expect(average).toBeCloseTo(must(mean) * 2, 6);
        expect(count).toBeCloseTo(must(variants), 6);
        expect(turns).toBeCloseTo(must(sold.get(key)?.[0]) / (must(mean) * 2), 9);
      }
      expect(answer.notices).toContainEqual({
        code: "photo_date",
        measure: "doble",
        period: "2026-08-01",
        date: "2026-08-31",
      });
    });

    it("un TOTAL no suma fotos de varios días", async () => {
      const asked = { measures: ["parte", "parte_del_mes"], by: stockQuestion.by };
      const answer = await ask(asked, { model: the() });
      expect(answer.notices).toContainEqual({
        code: "measure_not_available",
        measure: "parte",
        reason: "not_additive_over_time",
        name: null,
      });
      const byMonth = new Map<string, number>();
      for (const [month, , none, share] of answer.rows) {
        expect(none).toBeNull();
        byMonth.set(month as string, (byMonth.get(month as string) ?? 0) + Number(share));
      }
      for (const sum of byMonth.values()) expect(sum).toBeCloseTo(1, 9);
      // Without cutting by time it is the share in the last snapshot.
      const now = await ask(
        { measures: ["parte"], by: [{ dimension: "region" }] },
        { model: the() },
      );
      expect(total(now.rows, (row) => Number(row[1]))).toBeCloseTo(1, 9);
    });

    it.each([
      ["la fecha de la foto, con otro nombre", "dia"],
      ["una columna del calendario", "periodo"],
    ])("tampoco si el corte que se quita es %s", async (_, dimension) => {
      const named = the();
      named.dimensions.dia = { table: "inventario", column: "fecha" };
      named.dimensions.periodo = { table: "calendario", column: "periodo_comercial" };
      const asked = { measures: ["parte"], by: [{ dimension }] };
      expect(await reasonOf(ask(asked, { model: named }))).toBe("not_additive_over_time");
    });

    it("la medida dice cómo se junta la foto, y lo que no es foto se suma", async () => {
      const answer = await ask(
        { measures: ["junto", "unidades", "existencias_medias"] },
        {
          model: withFormulas({
            junto: stockOf("SUM([lineas].[unidades]) / SUM([inventario].[existencias])", "average"),
          }),
        },
      );
      const [together, units, mean] = must(answer.rows[0]).map(Number);
      expect(together).toBeCloseTo(must(units) / must(mean), 9);
    });

    it("contar donde no hay ninguna foto no da cero: no se sabe", async () => {
      const region = north();
      const answer = await ask(
        { measures: ["venta", "contado", "variantes"], by: [{ dimension: "region" }] },
        {
          model: withFormulas({
            contado: stockOf("COUNTROWS([inventario]) + 1", "last"),
          }),
          setup: {
            queries: {
              inventario: `select i.* from ref.inventario i join ref.tiendas t using (tienda_id)
                where t.region <> '${region}'`,
            },
          },
        },
      );
      const row = must(answer.rows.find((one) => one[0] === region));
      expect(row[1]).not.toBeNull();
      expect(row.slice(2)).toEqual([null, null]);
      expect(answer.rows.filter((one) => one[2] !== null).length).toBeGreaterThan(1);
    });

    it("un promedio en el tiempo del mayor de una fecha se niega", async () => {
      const named = withFormulas({
        dias: stockOf(
          'DATEDIFF(MIN([inventario].[cargado_en]), MAX([inventario].[cargado_en]), "day")',
          "average",
        ),
      });
      named.dimensions.cargado = { table: "inventario", column: "cargado_en", date: "instant" };
      expect(await reasonOf(ask({ measures: ["dias"] }, { model: named }))).toBe(
        "not_additive_over_time",
      );
    });

    it("con solo los cambios anotados, la fecha de una fila no se puede leer si era un momento", async () => {
      const named = withFormulas({
        del_anio: stockOf("COUNTROWS([inventario], YEAR([inventario].[fecha]) = 2026)", "last"),
      });
      const table = must(named.tables.inventario);
      if (table.kind === "snapshot") {
        table.gaps = "carry";
        table.date = { column: "fecha", kind: "instant", grain: "day" };
      }
      const setup: Setup = {
        queries: {
          inventario: `select fecha::timestamp at time zone 'UTC' as fecha, tienda_id, variante_id,
            existencias, cargado_en from ref.inventario`,
        },
        said: { inventario: { fecha: { type: "datetime" } } },
      };
      await expect(ask({ measures: ["del_anio"] }, { model: named, setup })).rejects.toMatchObject({
        details: { reason: "grain_not_available", name: "fecha" },
      });
    });

    it("la fila del resto no tiene cifra si suma fotos de varios días, y el resto sí", async () => {
      const answer = await ask(
        {
          measures: ["rotacion", "unidades"],
          by: [{ dimension: "fecha", level: "month" }],
          limit: { count: 1, rest: true },
        },
        { model: the() },
      );
      expect(answer.rows[1]?.[1]).toBeNull();
      expect(answer.rows[1]?.[2]).not.toBeNull();
      expect(answer.notices).toContainEqual({
        code: "measure_not_available",
        measure: "rotacion",
        reason: "not_additive_over_time",
        name: null,
      });
    });

    it("anotando solo los cambios, la cuenta se hace sobre lo que valía cada día", async () => {
      const changes = `select fecha, tienda_id, variante_id, existencias, cargado_en from (
        select *, lag(existencias) over (partition by tienda_id, variante_id order by fecha) as p
        from ref.inventario) as x where p is distinct from existencias`;
      const carried = the();
      const table = must(carried.tables.inventario);
      if (table.kind === "snapshot") table.gaps = "carry";
      const answer = await ask(
        {
          ...stockQuestion,
          measures: ["existencias", "doble", "existencias_medias", "doble_medio"],
        },
        { model: carried, setup: { queries: { inventario: changes } } },
      );
      expect(answer.rows.length).toBeGreaterThan(5);
      for (const [, , last, double, mean, average] of answer.rows) {
        expect(Number(double)).toBe(Number(last) * 2);
        expect(Number(average)).toBeCloseTo(Number(mean) * 2, 6);
      }
    });
  });

  describe("monedas", () => {
    const perOrder = {
      kind: "column" as const,
      columns: [
        { table: "pedidos", column: "moneda" },
        { table: "sucursales", column: "moneda" },
      ],
    };
    const money: Setup = {
      said: { pedidos_exterior: { importe: { format: "currency" } } },
    };
    const the = (change?: (model: DataModel) => void) =>
      withFormulas(
        {
          doble: formulaMeasure("SUM([pedidos].[importe] * 2)", { currency: perOrder }),
          grandes: formulaMeasure("COUNTROWS([pedidos], [pedidos].[importe] > 0)", {
            currency: perOrder,
          }),
          por_pedido: "[doble] / COUNTROWS([pedidos])",
          razon: "[doble] / [pedidos]",
          parte: "[pedidos] / TOTAL([pedidos])",
          por_plata: formulaMeasure("AVERAGE([pedidos].[unidades] / [pedidos].[importe])", {
            currency: perOrder,
          }),
          junta: "[pedidos] + [venta]",
        },
        A,
        change,
      );

    it.each(["XAA", "XQB", "XCC"])(
      "se convierte el resultado de cada fila a %s",
      async (target) => {
        const measures = ["doble", "por_pedido", "razon", "junta"];
        const answer = await ask({ measures, currency: target }, { model: the(), setup: money });
        const wanted = converted(target);
        const [double, each, two] = must(answer.rows[0]).map(Number);
        expect(must(double) / (wanted.total * 2)).toBeCloseTo(1, 9);
        expect(must(each) / ((wanted.total * 2) / orders().length)).toBeCloseTo(1, 9);
        expect(two).toBeCloseTo(2, 9);
        expect(answer.columns.map((column) => column.currency)).toEqual([
          target,
          target,
          undefined,
          target,
        ]);
        const both = await ask({ measures: ["pedidos", "venta"], currency: target });
        const sum = total(must(both.rows[0]), Number);
        expect(Number(answer.rows[0]?.[3]) / sum).toBeCloseTo(1, 9);
        const fallback = answer.notices.flatMap((one) =>
          one.code === "rate_fallback" && one.measure === "doble"
            ? [[one.currency, one.rows] as const]
            : [],
        );
        expect(new Map(fallback)).toEqual(wanted.older);
      },
    );

    it("lo que va dividido por un monto se divide por la tasa", async () => {
      const target = "XCC";
      const answer = await ask(
        { measures: ["por_plata"], currency: target },
        { model: the(), setup: money },
      );
      const units = data.records("pedidos_exterior").map((row) => Number(row.unidades));
      const each = orders().flatMap((order, i) => {
        const { total: amount, missing } = converted(target, undefined, [order]);
        return order.currency === null || missing.size > 0 ? [] : [must(units[i]) / amount];
      });
      const wanted = total(each, (one) => one) / each.length;
      expect(Number(answer.rows[0]?.[0]) / wanted).toBeCloseTo(1, 9);
      expect(answer.columns[0]?.currency).toBeUndefined();
    });

    it("sin moneda elegida la fórmula también sale separada, y su TOTAL va por moneda", async () => {
      const answer = await ask(
        { measures: ["doble", "parte", "pedidos"], by: [{ dimension: "fecha", level: "month" }] },
        { model: the(), setup: money },
      );
      const codes = [...new Set(orders().flatMap((one) => one.currency ?? []))].sort();
      // A share is not money: it says which currency its rows are in, not that it is in it.
      expect(
        answer.columns.slice(1).map((one) => [one.name, one.currency, one.splitCurrency]),
      ).toEqual(
        ["doble", "parte", "pedidos"].flatMap((name) =>
          codes.map((code) =>
            name === "parte" ? [name, undefined, code] : [name, code, undefined],
          ),
        ),
      );
      codes.forEach((_, i) => {
        const [doubles, shares, plain] = [0, 1, 2].map((n) => 1 + n * codes.length + i);
        for (const row of answer.rows) {
          const amount = row[must(plain)];
          if (amount === null) expect(row[must(doubles)]).toBeNull();
          else expect(Number(row[must(doubles)])).toBeCloseTo(Number(amount) * 2, 6);
        }
        expect(total(answer.rows, (row) => Number(row[must(shares)] ?? 0))).toBeCloseTo(1, 9);
      });
    });

    it("sin moneda elegida, lo que no es plata cuenta solo las filas de cada moneda", async () => {
      const the = withFormulas(
        {
          por_pedido: "[pedidos] / COUNTROWS([pedidos])",
          por_unidad: "[piezas] / [pedidos]",
          de_todos: "[pedidos] / TOTAL([cuantos])",
          repartido: "[pedidos] / TOTAL([cuantos], [fecha])",
        },
        A,
        (m) => {
          m.measures.piezas = {
            table: "pedidos",
            value: { kind: "aggregate", agg: "sum", column: "unidades" },
          };
          m.measures.cuantos = {
            table: "pedidos",
            value: { kind: "aggregate", agg: "count_rows" },
          };
        },
      );
      const names = ["por_pedido", "por_unidad", "de_todos", "repartido"];
      const by = [{ dimension: "fecha", level: "month" }];
      const units = data.records("pedidos_exterior").map((row) => Number(row.unidades));
      const rows = orders().map((order, i) => ({ ...order, units: must(units[i]) }));
      const codes = [...new Set(rows.flatMap((one) => one.currency ?? []))].sort();
      expect(codes.length).toBeGreaterThan(2);
      const check = (answer: DataModelAnswer, cuts: number, left: (month: string) => boolean) => {
        let compared = 0;
        const from = answer.columns.findIndex((one) => one.name === "por_pedido");
        answer.rows.forEach((row, at) => {
          codes.forEach((code, i) => {
            const all = rows.filter((one) => one.currency === code);
            const here = all.filter((one) => {
              const month = period(one.day, "month", A);
              return at === answer.restRow ? left(month) : cuts === 0 || month === row[0];
            });
            const amount = total(here, (one) => one.amount);
            const wanted = [
              ratio(amount, here.length),
              ratio(
                total(here, (one) => one.units),
                amount,
              ),
              here.length === 0 ? null : amount / all.length,
              // It keeps all the cuts: it is the count of the same row, also in that of the rest.
              ratio(amount, here.length),
            ];
            wanted.forEach((value, n) => {
              const got = row[from + n * codes.length + i];
              if (value === null) expect(got, `${names[n]} ${code}`).toBeNull();
              else expect(Number(got) / value, `${names[n]} ${code}`).toBeCloseTo(1, 9);
              compared += 1;
            });
          });
        });
        return compared;
      };
      const whole = await ask({ measures: names }, { model: the });
      check(whole, 0, () => false);
      // Not one row without currency, and that some are missing does not mean the count lacks a
      // part.
      const without = rows.filter((one) => one.currency === null).length;
      expect(without).toBeGreaterThan(0);
      expect(whole.notices).toEqual(
        names.map((measure) => ({ code: "currency_missing", measure, rows: without })),
      );

      const each = await ask({ measures: names, by }, { model: the });
      expect(check(each, 1, () => false)).toBeGreaterThan(40);
      expect(each.notices.filter((one) => one.code === "empty_operands")).toEqual([]);

      const first = each.rows[0]?.[0];
      const rest = await ask(
        { measures: names, by, limit: { count: 1, rest: true } },
        { model: the },
      );
      expect(rest.restRow).toBe(1);
      check(rest, 1, (month) => month !== first);

      // The same count, alone, is still that of all the rows.
      const beside = await ask({ measures: ["cuantos", "por_pedido"] }, { model: the });
      expect(beside.rows[0]?.[0]).toBe(rows.length);
      check(
        await ask(
          { measures: names, filters: [{ field: "fecha", op: "gte", value: "2026-01-01" }] },
          { model: the },
        ),
        0,
        () => false,
      );
    });

    it("una cuenta de otra tabla se separa por la misma columna, si llega a ella", async () => {
      const branch = {
        kind: "column" as const,
        columns: [{ table: "sucursales", column: "moneda" }],
      };
      const the = withFormulas({
        por_sucursal: formulaMeasure("SUM([pedidos].[importe]) / COUNTROWS([sucursales])", {
          currency: branch,
        }),
        por_linea: "[pedidos] / COUNTROWS([lineas])",
      });
      const answer = await ask({ measures: ["por_sucursal"] }, { model: the, setup: money });
      const branches = data.records("sucursales_exterior");
      const home = new Map(branches.map((row) => [row.codigo, row.moneda as string | null]));
      for (const [i, { currency }] of answer.columns.entries()) {
        const amount = total(
          data
            .records("pedidos_exterior")
            .filter((row) => home.get(row.sucursal_codigo) === currency),
          (row) => Number(row.importe),
        );
        const there = branches.filter((row) => row.moneda === currency).length;
        const got = answer.rows[0]?.[i];
        if (amount === 0) expect(got === null || Number(got) === 0).toBe(true);
        else expect(Number(got)).toBeCloseTo(amount / there, 6);
      }
      expect(answer.columns.length).toBeGreaterThan(1);

      // A sale line does not say which currency it is in: there is no reason to divide.
      const measures = ["por_linea", "venta"];
      const lost = await ask({ measures }, { model: the, setup: money });
      expect(lost.rows[0]?.[0]).toBeNull();
      expect(lost.rows[0]?.[1]).not.toBeNull();
      expect(lost.notices).toContainEqual({
        code: "measure_not_available",
        measure: "por_linea",
        reason: "mixed_units",
        name: null,
      });
      const asked = await ask({ measures, currency: "XCC" }, { model: the, setup: money });
      expect(asked.rows[0]?.[0]).not.toBeNull();
    });

    it("una columna que no está marcada como monto no se suma callando la moneda declarada", async () => {
      const the = withFormulas({
        suelta: formulaMeasure("SUM([pedidos].[importe])", { currency: perOrder }),
      });
      const answer = await ask(
        { measures: ["suelta", "pedidos"], currency: "XAA" },
        { model: the },
      );
      expect(answer.rows[0]?.[0]).toBeNull();
      expect(answer.notices).toContainEqual({
        code: "measure_not_available",
        measure: "suelta",
        reason: "unknown_name",
        name: null,
      });
      const marked = await ask(
        { measures: ["suelta", "pedidos"], currency: "XAA" },
        { model: the, setup: money },
      );
      expect(Number(marked.rows[0]?.[0])).toBeCloseTo(Number(marked.rows[0]?.[1]), 6);
    });

    it("sin moneda elegida, dos montos en monedas distintas no se juntan", async () => {
      const answer = await ask({ measures: ["junta", "venta"] }, { model: the(), setup: money });
      expect(answer.rows[0]?.[0]).toBeNull();
      expect(answer.notices).toContainEqual({
        code: "measure_not_available",
        measure: "junta",
        reason: "mixed_units",
        name: null,
      });
    });

    it("ni se dividen si salen de partes distintas: no hay columna donde poner el resultado", async () => {
      const crossed = withFormulas({
        cruzada: "[pedidos] / [venta]",
        // The sale stays in its currency, and what decides whether it comes out is in others.
        elegida: "IF([pedidos] > 0, [venta], 0)",
        propia: "[pedidos] / COUNTROWS([pedidos])",
      });
      const measures = ["cruzada", "elegida", "propia"];
      const answer = await ask({ measures }, { model: crossed });
      expect(answer.rows[0]?.slice(0, 2)).toEqual([null, null]);
      expect(answer.rows[0]?.slice(2).every((value) => value !== null)).toBe(true);
      for (const measure of ["cruzada", "elegida"]) {
        expect(answer.notices).toContainEqual({
          code: "measure_not_available",
          measure,
          reason: "mixed_units",
          name: null,
        });
      }
      const converted = await ask({ measures, currency: "XCC" }, { model: crossed });
      expect(converted.rows[0]?.every((value) => value !== null)).toBe(true);
    });

    it("el mismo resumen con otra moneda declarada es otro total", async () => {
      const text = "SUM([pedidos].[importe] * 2)";
      const fixed = { kind: "fixed" as const, currency: "XQB" };
      const the = withFormulas({
        cada_una: formulaMeasure(text, { currency: perOrder }),
        toda_xqb: formulaMeasure(text, { currency: fixed }),
      });
      const answer = await ask(
        { measures: ["cada_una", "toda_xqb"], currency: "XCC" },
        { model: the, setup: money },
      );
      const same = orders().map((order) => ({ ...order, currency: "XQB" }));
      const [own, all] = must(answer.rows[0]).map(Number);
      expect(must(own) / (converted("XCC").total * 2)).toBeCloseTo(1, 9);
      expect(must(all) / (converted("XCC", undefined, same).total * 2)).toBeCloseTo(1, 9);
    });

    it("lo dividido por un monto y vuelto a multiplicar por otro no queda en ninguna", async () => {
      const crossed = the();
      crossed.measures.vuelta = formulaMeasure("[por_plata] * [pedidos]");
      crossed.measures.por_plata = formulaMeasure(
        "SUM([pedidos].[unidades] / [pedidos].[importe])",
        { currency: perOrder },
      );
      const answer = await ask(
        { measures: ["por_plata", "pedidos", "vuelta"], currency: "XCC" },
        { model: crossed, setup: money },
      );
      const [each, amount, back] = must(answer.rows[0]).map(Number);
      expect(back).toBeCloseTo(must(each) * must(amount), 6);
      expect(answer.columns.map((one) => [one.type, one.currency])).toEqual([
        ["float", undefined],
        ["decimal", "XCC"],
        ["float", undefined],
      ]);
    });

    it("sin moneda en el espacio, o sin filas que digan la suya, la columna no nombra ninguna", async () => {
      const plain = withFormulas({
        media: "SUM([lineas].[importe_neto]) / [boletas]",
        doble: formulaMeasure("SUM([pedidos].[importe] * 2)", { currency: perOrder }),
      });
      const setup: Setup = {
        said: {
          venta_lineas: { importe_neto: { format: "currency" } },
          pedidos_exterior: { importe: { format: "currency" } },
        },
      };
      const without = await ask({ measures: ["media"] }, { model: plain, setup, currency: null });
      expect(without.rows[0]?.[0]).not.toBeNull();
      expect(without.columns[0]).toEqual({
        name: "media",
        role: "measure",
        type: "float",
        divided: true,
      });
      const asked = await ask({ measures: ["media"] }, { model: plain, setup });
      expect(asked.columns[0]?.currency).toBe("XAA");
      const nobody = await ask(
        {
          measures: ["doble"],
          filters: [{ field: "fecha", op: "lt", value: "2000-01-01" }],
        },
        { model: plain, setup },
      );
      expect(nobody.columns).toEqual([{ name: "doble", role: "measure", type: "decimal" }]);
      expect(nobody.rows).toEqual([[null]]);
    });

    it("lo que no tiene tasa queda fuera y se dice de la fórmula, sin monto", async () => {
      const setup: Setup = {
        ...money,
        queries: {
          tipos_cambio: `select * from ref.tipos_cambio
            where not (moneda = 'XQB' and fecha between '2026-08-05' and '2026-08-30')`,
        },
      };
      const asked = { measures: ["razon"], currency: "XCC" };
      const answer = await ask(asked, { model: the(), setup });
      const wanted = converted(
        "XCC",
        (currency, day) => currency === "XQB" && day >= "2026-08-05" && day <= "2026-08-30",
      );
      expect(answer.notices.filter((one) => one.code === "rate_missing")).toEqual(
        [...wanted.missing].map(([currency, rows]) => ({
          code: "rate_missing",
          measure: "razon",
          currency,
          rows,
          amount: null,
        })),
      );
    });
  });

  describe("permisos", () => {
    const sensitive = (name: string, kind: "sensitive" | "hidden"): Setup => ({
      policies: {
        venta_lineas: { rows: [], columns: [{ column: name, class: kind }] },
      },
    });
    const nobody: AccessSubject = { grants: new Map(), seesSensitive: false };

    it.each(["sensitive", "hidden"] as const)(
      "con una columna %s en cualquier parte, la medida no se entrega",
      async (kind) => {
        const the = withFormulas({
          bruto: "SUM([lineas].[unidades] * [lineas].[precio_unitario])",
          caras: "COUNTROWS([lineas], [lineas].[precio_unitario] > 100)",
          indirecta: "[unidades] / [bruto]",
          libre: "[unidades] / [boletas]",
        });
        const answer = await ask(
          { measures: ["bruto", "caras", "indirecta", "libre"] },
          { model: the, setup: sensitive("precio_unitario", kind), subject: nobody },
        );
        const [gross, dear, indirect, free] = must(answer.rows[0]);
        expect([gross, dear, indirect]).toEqual([null, null, null]);
        expect(free).not.toBeNull();
        for (const measure of ["bruto", "caras", "indirecta"]) {
          expect(answer.notices).toContainEqual({ code: "restricted", measure });
        }
        for (const { query } of statements) expect(query.sql).not.toContain("precio_unitario");
      },
    );

    it("un TOTAL mira las mismas filas que su medida, también con otra relación elegida", async () => {
      const region = north();
      const moved = `select venta_id, linea, tipo, canal_id,
          case when linea = 2 then 1 + (tienda_id % 9) else tienda_id end as tienda_id,
          fecha_negocio, variante_id, producto_id, marca_id, unidades, precio_unitario,
          descuento_linea, descuento_boleta, importe_neto, cargado_en from ref.venta_lineas`;
      const options = {
        model: withFormulas({
          de_todos: "TOTAL([venta])",
          de_alguna: 'SUM([lineas].[importe_neto], [tiendas].[region] <> "")',
        }),
        setup: { ...BY_REGION, queries: { venta_lineas: moved } },
        subject: holding([region]),
      };
      const relations = ["venta_tienda"];
      const by = [{ dimension: "tienda" }];
      const usual = await ask({ measures: ["venta"], by, relations }, options);
      const allowed = total(usual.rows, (row) => cents(row[1]));
      const answer = await ask({ measures: ["de_todos", "venta"], by, relations }, options);
      expect(answer.rows.length).toBeGreaterThan(0);
      for (const row of answer.rows) expect(cents(row[1])).toBe(allowed);
      const alone = await ask({ measures: ["de_alguna"], relations }, options);
      expect(cents(alone.rows[0]?.[0])).toBe(allowed);
    });

    // A row that makes the count fail: multiplied by ten it does not fit in an approximate number.
    const explosive = (where: string): Setup => ({
      queries: {
        venta_lineas: `select l.*, case when ${where} then 1e308 else 1 end::float8 as peso
          from ref.venta_lineas l join ref.tiendas t using (tienda_id)`.replace(
          "l.*",
          "l.venta_id, l.linea, l.tipo, l.canal_id, l.tienda_id, l.fecha_negocio, l.variante_id, l.producto_id, l.marca_id, l.unidades, l.precio_unitario, l.descuento_linea, l.descuento_boleta, l.importe_neto, l.cargado_en",
        ),
      },
      extra: {
        venta_lineas: [
          {
            name: "peso",
            type: "float",
            label: null,
            format: null,
            decimals: null,
            currency: null,
            unit: null,
            role: "dimension",
          },
        ],
      },
    });
    const heavy = () => withFormulas({ peso: "SUM([lineas].[peso] * 10)" });

    it("una fila que no se ve no hace fallar la cuenta", async () => {
      const region = north();
      const setup = explosive(`t.region <> '${region}'`);
      const question = { measures: ["peso"], by: [{ dimension: "marca" }] };
      await expect(ask(question, { model: heavy(), setup })).rejects.toThrow();
      const answer = await ask(question, {
        model: heavy(),
        setup: { ...setup, ...BY_REGION },
        subject: holding([region]),
      });
      const mine = lines().filter((row) => row.region === region);
      expect(total(answer.rows, (row) => Number(row[1]))).toBe(mine.length * 10);
    });

    it("ni una que la pregunta dejó fuera", async () => {
      const setup = explosive("l.fecha_negocio < '2026-09-01'");
      const answer = await ask(
        { measures: ["peso"], filters: [{ field: "fecha", op: "gte", value: "2026-09-01" }] },
        { model: heavy(), setup },
      );
      const later = lines().filter((row) => row.day >= "2026-09-01" && row.region !== null);
      expect(Number(answer.rows[0]?.[0])).toBe(later.length * 10);
    });
  });

  describe("vacíos", () => {
    it("dice en cuántas filas faltaba una parte y cuál, y en cuántos grupos", async () => {
      const setup: Setup = {
        queries: {
          venta_lineas: `select venta_id, linea, tipo, canal_id, tienda_id, fecha_negocio,
            variante_id, producto_id, marca_id, unidades, precio_unitario,
            case when linea = 2 then null else descuento_linea end as descuento_linea,
            descuento_boleta, importe_neto, cargado_en from ref.venta_lineas`,
        },
      };
      const the = withFormulas({
        neto: "SUM([lineas].[importe_neto] - [lineas].[descuento_linea])",
        cubierto: "SUM([lineas].[importe_neto] - IFEMPTY([lineas].[descuento_linea], 0))",
        falta: `SUM([lineas].[unidades], [tiendas].[region] = "${north()}") - [unidades]`,
      });
      const answer = await ask(
        { measures: ["neto", "cubierto", "falta"], by: [{ dimension: "region" }] },
        { model: the, setup },
      );
      const empty = data.records("venta_lineas").filter((row) => row.linea === 2);
      expect(empty.length).toBeGreaterThan(0);
      expect(answer.notices.filter((one) => one.code === "empty_operands")).toEqual([
        {
          code: "empty_operands",
          measure: "neto",
          of: "rows",
          count: empty.length,
          columns: [{ table: "lineas", column: "descuento_linea" }],
        },
        // A sale without a store has no region: whether it belongs to that one or not is not known.
        {
          code: "empty_operands",
          measure: "falta",
          of: "rows",
          count: lines().filter((row) => row.region === null).length,
          columns: [{ table: "tiendas", column: "region" }],
        },
        {
          code: "empty_operands",
          measure: "falta",
          of: "groups",
          count: answer.rows.length - 1,
        },
      ]);
    });
  });

  it("dos partes con vacíos en las mismas filas avisan una vez, con la que cuenta más", async () => {
    const setup: Setup = {
      queries: {
        venta_lineas: `select venta_id, linea, tipo, canal_id, tienda_id, fecha_negocio,
          variante_id, producto_id, marca_id, unidades, precio_unitario,
          case when linea <= 2 then null else descuento_linea end as descuento_linea,
          descuento_boleta, importe_neto, cargado_en from ref.venta_lineas`,
      },
    };
    const net = "[lineas].[importe_neto] - [lineas].[descuento_linea]";
    const the = withFormulas({ dos: `SUM(${net}, [lineas].[linea] = 2) + SUM(${net})` });
    const answer = await ask({ measures: ["dos"] }, { model: the, setup });
    const counts = answer.notices.flatMap((one) =>
      one.code === "empty_operands" && one.of === "rows" ? [one.count] : [],
    );
    expect(counts).toEqual([
      data.records("venta_lineas").filter((row) => (row.linea as number) <= 2).length,
    ]);
  });

  it("contar donde no hubo filas vale cero también dentro de una fórmula", async () => {
    const { marca_id, nombre: name } = must(data.records("marcas")[0]);
    const setup: Setup = {
      queries: {
        ...matched(),
        venta_lineas: `select * from ref.venta_lineas where marca_id <> ${marca_id}`,
      },
    };
    const the = withFormulas({ mas_una: "[lineas] + 1", mas_plata: "[venta] * 2" });
    const answer = await ask(
      { measures: ["presupuesto", "mas_una", "mas_plata"], by: [{ dimension: "marca" }] },
      { model: the, setup },
    );
    const row = must(answer.rows.find((one) => one[0] === name));
    expect(row[1]).not.toBeNull();
    expect(row.slice(2)).toEqual([1, null]);
  });

  it("en la fila del resto, un TOTAL que conserva un corte es el de toda la pregunta", async () => {
    const answer = await ask(
      {
        measures: ["en_la_region", "venta"],
        by: [{ dimension: "region" }, { dimension: "tienda" }],
        limit: { count: 2, rest: true },
      },
      { model: withFormulas(texts()) },
    );
    const [share, amount] = must(answer.rows[2]).slice(2).map(Number);
    expect(share).toBeCloseTo(must(amount) / net(details()), 9);
  });

  it("si entre todas piden demasiados totales, se dice cuál es el tope", async () => {
    const many = (from: number) =>
      Array.from({ length: 60 }, (_, i) => `SUM([lineas].[unidades] * ${from + i})`).join(" + ");
    const the = withFormulas({ unas: many(1), otras: many(100) });
    expect((await ask({ measures: ["unas"] }, { model: the })).rows[0]?.[0]).not.toBeNull();
    await expect(ask({ measures: ["unas", "otras"] }, { model: the })).rejects.toMatchObject({
      details: { reason: "formula_too_large", maximum: 100 },
    });
  });

  it("una fuente que no calcula fórmulas igual entrega las medidas de siempre", async () => {
    const { formulas: _, ...dialect } = POSTGRES_MANIFEST.dialect as SqlDialect;
    const answer = await ask(
      { measures: ["venta", "por_boleta", "bruto"] },
      { model: withFormulas(texts()), setup: { dialect } },
    );
    expect(Number(answer.rows[0]?.[0])).toBeCloseTo(net(details()), 6);
    // The count between totals is done by the server: that one asks nothing of the source.
    expect(answer.rows[0]?.[1]).not.toBeNull();
    expect(answer.rows[0]?.[2]).toBeNull();
    expect(answer.notices).toContainEqual({
      code: "measure_not_available",
      measure: "bruto",
      reason: "formula_not_available",
      name: "sum",
    });
  });

  it("una fecha declarada local que trae zona no se usa en una fórmula", async () => {
    const the = withFormulas(
      { de_manana: "COUNTROWS([ventas], HOUR([ventas].[vendido_en]) < 12)" },
      A,
      (m) => {
        const table = must(m.tables.ventas);
        if (table.kind === "rows") {
          table.otherDates = { momento: { column: "vendido_en", kind: "local", grain: "day" } };
        }
      },
    );
    expect(await reasonOf(ask({ measures: ["de_manana"] }, { model: the }))).toBe(
      "date_type_mismatch",
    );
  });

  it("las fechas de una fórmula van en la zona y la semana del modelo", async () => {
    for (const config of [A, B]) {
      const the = withFormulas(
        {
          de_manana: "COUNTROWS([ventas], HOUR([ventas].[vendido_en]) < 12)",
          primer_dia: "COUNTROWS([ventas], WEEKDAY([ventas].[vendido_en]) = 1)",
          desde_hoy:
            'COUNTROWS([ventas], [ventas].[fecha_negocio] >= DATEADD(TODAY(), -30, "day"))',
        },
        config,
      );
      const answer = await ask(
        { measures: ["de_manana", "primer_dia", "desde_hoy"] },
        { model: the },
      );
      const sales = data.records("ventas");
      const moments = sales.map((row) => row.vendido_en as string);
      const hour = (moment: string) =>
        Number(
          new Intl.DateTimeFormat("en-GB", {
            timeZone: config.zone,
            hour: "2-digit",
            hourCycle: "h23",
          }).format(new Date(moment)),
        );
      const weekday = (moment: string) =>
        ((utc(dayOfInstant(moment, config.zone)).getUTCDay() + 6) % 7) + 1;
      expect(answer.rows[0]).toEqual([
        moments.filter((one) => hour(one) < 12).length,
        moments.filter((one) => weekday(one) === config.weekStart).length,
        sales.filter((row) => (row.fecha_negocio as string) >= "2026-09-01").length,
      ]);
    }
  });

  it("la unidad que nombra una medida vale para la que la usa", async () => {
    const the = withFormulas(
      {
        ritmo: formulaMeasure("[unidades] / [cajas]", {
          format: { kind: "number", unit: "un por caja" },
        }),
        mas: "[ritmo] + [ritmo]",
        sin_nombre: "[unidades] / [cajas]",
        doble: "[unidades] + [unidades]",
      },
      A,
      (m) => {
        m.measures.cajas = {
          table: "lineas",
          value: { kind: "aggregate", agg: "count_rows" },
          format: { kind: "number", unit: "caja" },
        };
      },
    );
    const answer = await ask({ measures: ["ritmo", "mas", "sin_nombre", "doble"] }, { model: the });
    const all = details();
    const pace = must(
      ratio(
        total(all, (row) => row.unidades),
        all.length,
      ),
    );
    const [one, two, three] = must(answer.rows[0]).map(Number);
    expect(one).toBeCloseTo(pace, 9);
    expect(two).toBeCloseTo(pace * 2, 9);
    expect(three).toBeCloseTo(pace, 9);
    expect(answer.columns.map((column) => column.unit)).toEqual([
      "un por caja",
      "un por caja",
      undefined,
      "un",
    ]);
  });
});

// ── Comparing with another period (ADR 0162 and 0255) ──────────────────────────────────

describe("comparar con otro período", () => {
  type Rule =
    | { kind: "shift"; amount: number; unit: "day" | "week" | "month" | "year" }
    | { kind: "previous_period" };
  const between = (from: string, to: string) => ({
    field: "fecha",
    op: "between",
    value: [from, to],
  });
  const september = between("2026-09-01", "2026-09-30");
  const oneMonth: Rule = { kind: "shift", amount: 1, unit: "month" };
  const sevenDays: Rule = { kind: "shift", amount: 7, unit: "day" };

  /** The date a day is compared with, counted apart. `null`: that month does not have that day. */
  function pairOf(day: string, rule: Exclude<Rule, { kind: "previous_period" }>): string | null {
    if (rule.unit === "day" || rule.unit === "week") {
      return plus(day, -rule.amount * (rule.unit === "week" ? 7 : 1));
    }
    const date = utc(`${day.slice(0, 7)}-01`);
    date.setUTCMonth(date.getUTCMonth() - rule.amount * (rule.unit === "year" ? 12 : 1));
    const found = `${iso(date).slice(0, 7)}-${day.slice(8)}`;
    return Number.isNaN(utc(found).getTime()) || iso(utc(found)) !== found ? null : found;
  }
  const lastOfMonth = (day: string) => {
    const date = utc(`${day.slice(0, 7)}-01`);
    date.setUTCMonth(date.getUTCMonth() + 1);
    return plus(iso(date), -1);
  };

  /** Which days of the other period are asked for, and with which current day each is joined. */
  function other(from: string, to: string, rule: Rule) {
    const days: string[] = [];
    for (let day = from; day <= to; day = plus(day, 1)) days.push(day);
    const whole = from.endsWith("-01") && lastOfMonth(to) === to;
    const months =
      Number(to.slice(0, 4)) * 12 +
      Number(to.slice(5, 7)) -
      Number(from.slice(0, 4)) * 12 -
      Number(from.slice(5, 7)) +
      1;
    const shift =
      rule.kind === "shift"
        ? rule
        : whole
          ? { kind: "shift" as const, amount: months, unit: "month" as const }
          : { kind: "shift" as const, amount: days.length, unit: "day" as const };
    const exact = new Map<string, string>();
    for (const day of days) {
      const pair = pairOf(day, shift);
      if (pair !== null) exact.set(pair, day);
    }
    const asked = [...exact.keys()].sort();
    let last = must(asked.at(-1));
    if (whole && (shift.unit === "month" || shift.unit === "year")) last = lastOfMonth(last);
    return { first: must(asked[0]), last, exact };
  }

  type Kind = "exact" | "month";
  /** The current day that corresponds to a day of the other period in that cut. */
  const placeOf = (day: string, exact: ReadonlyMap<string, string>, kind: Kind) => {
    const pair = exact.get(day);
    if (pair !== undefined || kind === "exact") return pair ?? null;
    for (let at = day; at.slice(0, 7) === day.slice(0, 7); at = plus(at, -1)) {
      const found = exact.get(at);
      if (found !== undefined) return found;
    }
    return null;
  };

  /** Whoever asks only sees some weekdays of the calendar. */
  const byWeekday: DataAccessPolicy = {
    rows: [{ column: "dia_semana", attribute: "dias", attributeType: "number", operator: "in" }],
    columns: [],
  };
  const weekdays = (...values: string[]): AccessSubject => ({
    grants: new Map([["dias", { all: false as const, values }]]),
    seesSensitive: true,
  });

  const plusYear = (day: unknown, years: number) =>
    `${Number(String(day).slice(0, 4)) + years}${String(day).slice(4)}`;

  const calendarDay = () =>
    new Map(data.records("calendario").map((row) => [row.fecha as string, row]));
  const withDays = (config: Config) =>
    model(config, (m) => {
      m.dimensions.dia = { table: "calendario", column: "dia_semana" };
    });

  const cases = async (config: Config, seed: number) => {
    const dice = random(seed);
    const all = lines();
    const calendar = calendarDay();
    const the = withDays(config);
    const seen = { both: 0, before: 0, after: 0 };
    for (let i = 0; i < 60; i += 1) {
      const measures = dice.some(Object.keys(MEASURES), 3);
      if (measures.length === 0) measures.push("venta");
      const by: Cut[] = dice
        .some(["region", "marca", "canal", "dia", "fecha"], 2)
        .map((dimension) =>
          dimension === "fecha"
            ? {
                dimension,
                level: dice.pick(["day", "week", "month", "quarter", "year", "periodo_comercial"]),
              }
            : { dimension },
        );
      const [from, to] = dice.pick([
        ["2026-09-01", "2026-09-30"],
        ["2026-08-20", "2026-09-12"],
        ["2026-09-10", "2026-09-10"],
        ["2026-08-15", "2026-10-15"],
      ] as const);
      const compare = dice.pick<Rule>([
        oneMonth,
        sevenDays,
        { kind: "shift", amount: 3, unit: "week" },
        { kind: "shift", amount: 11, unit: "day" },
        { kind: "previous_period" },
      ]);
      const filters = dice.some<Filter>(
        [
          { field: "region", op: "ne", value: dice.pick(regions()) },
          { field: "canal", op: "eq", value: 1 },
          { field: "dia", op: "between", value: [2, 5] },
        ],
        2,
      );
      const question = { measures, by, compare, filters: [between(from, to), ...filters] };
      const note = `caso ${i} ${JSON.stringify(question)}`;
      const answer = await ask(question, { model: the });

      const { first, last, exact } = other(from, to, compare);
      expect(answer.comparison?.compared, note).toEqual({ from: first, to: last });
      const byDay = by.some(
        (cut) =>
          cut.dimension === "dia" ||
          ["day", "week", "periodo_comercial"].includes(cut.level ?? "month"),
      );
      const only = byDay || filters.some((one) => one.field === "dia");
      const fits = (row: Line, day: string) =>
        filters.every((one) => {
          if (one.field !== "dia") return passes(row, one, config, false);
          const at = Number(calendar.get(day)?.dia_semana);
          return at >= 2 && at <= 5;
        });
      const keyOf = (row: Line, place: (kind: Kind) => string) =>
        JSON.stringify(
          by.map((cut) => {
            if (cut.dimension === "dia") return calendar.get(place("exact"))?.dia_semana;
            if (cut.level === "periodo_comercial") {
              return calendar.get(place("exact"))?.periodo_comercial;
            }
            if (cut.dimension !== "fecha") return cutOf(row, cut, config, false);
            const day = place(["day", "week"].includes(must(cut.level)) ? "exact" : "month");
            return period(day, must(cut.level), config);
          }),
        );
      const now = new Map<string, Line[]>();
      const before = new Map<string, Line[]>();
      const add = (to: Map<string, Line[]>, key: string, row: Line) =>
        to.set(key, [...(to.get(key) ?? []), row]);
      for (const row of all) {
        if (row.day >= from && row.day <= to && fits(row, row.day)) {
          add(
            now,
            keyOf(row, () => row.day),
            row,
          );
        }
        if (row.day < first || row.day > last) continue;
        const pair = exact.get(row.day);
        if (only && (pair === undefined || !fits(row, pair))) continue;
        if (!only && !fits(row, row.day)) continue;
        const key = keyOf(row, (kind) => must(placeOf(row.day, exact, kind) ?? undefined));
        add(before, key, row);
      }
      if (by.length === 0 && now.size === 0) now.set("[]", []);

      const wide = answer.columns.length - by.length;
      expect(wide, note).toBe(measures.length * 4);
      const keys = answer.rows.map((row) => JSON.stringify(row.slice(0, by.length)));
      expect([...keys].sort(), note).toEqual(
        [...new Set([...now.keys(), ...before.keys()])].sort(),
      );
      answer.rows.forEach((row, r) => {
        const key = must(keys[r]);
        const [mine, theirs] = [now.get(key) ?? [], before.get(key) ?? []];
        if (mine.length > 0 && theirs.length > 0) seen.both += 1;
        else if (mine.length > 0) seen.after += 1;
        else seen.before += 1;
        measures.forEach((name, m) => {
          const at = by.length + m * 4;
          expect(answer.columns.slice(at, at + 4).map((one) => [one.name, one.part])).toEqual([
            [name, undefined],
            [name, "comparison"],
            [name, "difference"],
            [name, "change"],
          ]);
          const counts = ["lineas", "boletas", "compradores"].includes(name);
          const of = (rows: Line[]) =>
            rows.length === 0 ? (counts ? 0 : null) : must(MEASURES[name])(rows);
          const [a, b] = [of(mine), of(theirs)];
          const money = name === "venta" || name === "mayor" ? 100 : 1;
          const wanted = [
            a,
            b,
            a === null || b === null ? null : a - b,
            a === null || b === null || b === 0 ? null : (a - b) / Math.abs(b),
          ];
          wanted.forEach((value, k) => {
            const got = row[at + k];
            const text = `${note} ${key} ${name} ${k}`;
            if (value === null) expect(got, text).toBeNull();
            else expect(Number(got) * (k < 3 ? money : 1), text).toBeCloseTo(value, 6);
          });
        });
      });
    }
    // That there are all three: rows with both figures, only with the previous one and only with
    // the current one.
    expect(seen.both).toBeGreaterThan(200);
    expect(seen.before).toBeGreaterThan(20);
    expect(seen.after).toBeGreaterThan(10);
  };

  it("da lo mismo que la cuenta a mano", { timeout: 300_000 }, async () => {
    await cases(A, 53);
  });
  it("con otra zona, otra semana y otro año da lo suyo", { timeout: 300_000 }, async () => {
    await cases(B, 59);
  });

  it("un mes se compara entero, y el día que sobra solo falta donde se corta por día", async () => {
    const question = { measures: ["lineas"], compare: oneMonth, filters: [september] };
    const count = (from: string, to: string) =>
      lines().filter((row) => row.day >= from && row.day <= to).length;
    const august = count("2026-08-01", "2026-08-31");
    const whole = await ask(question);
    expect(whole.rows[0]?.slice(0, 2)).toEqual([count("2026-09-01", "2026-09-30"), august]);
    expect(whole.comparison).toEqual({
      against: "shift",
      shift: { amount: 1, unit: "month" },
      current: { from: "2026-09-01", to: "2026-09-30" },
      compared: { from: "2026-08-01", to: "2026-08-31" },
      inProgress: false,
      unpaired: { current: [], compared: ["2026-08-31"] },
    });
    const by = (level: string) => ({ ...question, by: [{ dimension: "fecha", level }] });
    const month = await ask(by("month"));
    expect(month.rows.map((row) => row.slice(0, 3))).toEqual([
      ["2026-09-01", count("2026-09-01", "2026-09-30"), august],
    ]);
    const days = await ask(by("day"));
    expect(total(days.rows, (row) => Number(row[2]))).toBe(count("2026-08-01", "2026-08-30"));
    // September has not yet ended on day 15.
    const early = await ask(question, { now: "2026-09-15T00:00:00Z" });
    expect(early.comparison?.inProgress).toBe(true);
  });

  it("un día sin pareja no cuenta cero: no tiene con qué compararse", async () => {
    const compare: Rule = { kind: "shift", amount: 2, unit: "month" };
    const by = [{ dimension: "fecha", level: "day" }];
    const august = between("2026-08-01", "2026-08-31");
    const answer = await ask(
      { measures: ["lineas", "cuenta"], by, compare, filters: [august] },
      { model: withFormulas({ cuenta: "COUNTROWS([lineas])" }) },
    );
    expect(answer.comparison?.unpaired).toEqual({ current: ["2026-08-31"], compared: [] });
    for (const [day, , before, , , , again] of answer.rows) {
      const none = day === "2026-08-31" ? null : 0;
      expect([before, again], String(day)).toEqual([none, none]);
    }
    // And if none has it, nothing is asked about the other period.
    const alone = { by, compare, filters: [between("2026-08-31", "2026-08-31")] };
    const nothing = await ask({ measures: ["lineas"], ...alone });
    expect(nothing.comparison?.compared).toBeNull();
    expect(nothing.rows.map((row) => row.slice(2))).toEqual([[null, null, null]]);
    expect(statements).toHaveLength(1);
  });

  /** The measures of all classes, and what is asked of each period separately. */
  const everything = [
    "venta",
    "promedio",
    "compradores",
    "existencias",
    "iniciales",
    "existencias_medias",
    "variantes",
    "pedidos",
    "por_boleta",
    "ticket_exterior",
    "ultimo_corte",
    "corte_medio",
  ];
  const all = (gaps: "none" | "carry" = "none") =>
    withFormulas(
      {
        por_boleta: "[venta] / [boletas]",
        ticket_exterior: "[pedidos] / COUNTROWS([pedidos])",
      },
      A,
      (m) => {
        const stock = must(m.tables.inventario);
        if (stock.kind === "snapshot") stock.gaps = gaps;
        // One snapshot per hour, with its moment.
        m.tables.cortes = {
          kind: "snapshot",
          datasetId: idOf("pedidos_exterior"),
          key: ["pedido_id"],
          date: { column: "vendido_en", kind: "instant", grain: "hour" },
          gaps: "none",
        };
        const value = { kind: "aggregate" as const, agg: "sum" as const, column: "unidades" };
        m.measures.ultimo_corte = { table: "cortes", value, overTime: "last" };
        m.measures.corte_medio = { table: "cortes", value, overTime: "average" };
      },
    );

  it("cada cifra es la que da el otro período al preguntarlo solo", {
    timeout: 300_000,
  }, async () => {
    const north = must(regions()[0]);
    const settings: [string, Ask, Record<string, unknown>][] = [
      ["en su moneda", {}, {}],
      ["con solo los cambios de la foto", { model: all("carry") }, {}],
      ["en otra moneda", {}, { currency: "XQB" }],
      ["con política", { setup: BY_REGION, subject: holding([north]) }, {}],
      [
        "con política en el calendario",
        {
          setup: { policies: { calendario: byWeekday } },
          subject: weekdays("1", "2", "6"),
        },
        {},
      ],
    ];
    for (const [title, options, more] of settings) {
      for (const by of [[], [{ dimension: "fecha", level: "day" }]]) {
        for (const name of everything) {
          const ours = { measures: [name], by, ...more };
          const now = between("2026-09-08", "2026-09-26");
          const answer = await ask(
            { ...ours, filters: [now], compare: sevenDays },
            { model: all(), ...options },
          );
          const alone = await ask(
            { ...ours, filters: [between("2026-09-01", "2026-09-19")] },
            { model: all(), ...options },
          );
          const note = `${title} ${name} ${by.length}`;
          const read = (from: DataModelAnswer, part: string | undefined, days: number) => {
            const columns = from.columns.flatMap((one, at) =>
              one.role === "measure" && one.part === part ? [{ one, at }] : [],
            );
            return from.rows.flatMap((row) =>
              columns.flatMap(({ one, at }) =>
                row[at] === null
                  ? []
                  : [
                      [
                        by.length === 0 ? "" : plus(String(row[0]), days),
                        one.currency ?? one.splitCurrency ?? "",
                        row[at],
                      ],
                    ],
              ),
            );
          };
          const zero = (list: unknown[][]) => list.filter(([, , value]) => value !== 0);
          const wanted = zero(read(alone, undefined, 0));
          // Orders do not reach the stores: with their policy they are not delivered.
          const denied = title === "con política" && alone.notices[0]?.code === "restricted";
          if (!denied) expect(wanted.length, note).toBeGreaterThan(0);
          expect(zero(read(answer, "comparison", -7)), note).toEqual(wanted);
          // The warnings of the other period say they are of it, and they are its own.
          const theirs = answer.notices.flatMap((one) =>
            "compared" in one && one.compared === true ? [one] : [],
          );
          const said = alone.notices.filter((one) => one.code !== "restricted");
          const sorted = (list: object[]) => list.map((one) => JSON.stringify(one)).sort();
          const back = theirs.map(({ compared: _, ...one }) =>
            "period" in one && one.period !== null ? { ...one, period: plus(one.period, -7) } : one,
          );
          expect(sorted(back), note).toEqual(sorted(said));
        }
      }
    }
  });

  it("el año pasado es la misma fecha, y el 29 de febrero no la tiene", async () => {
    const compare = { kind: "previous_year" };
    const leap = await ask({
      measures: ["lineas"],
      compare,
      filters: [between("2028-02-01", "2028-02-29")],
    });
    expect(leap.comparison).toEqual({
      against: "previous_year",
      current: { from: "2028-02-01", to: "2028-02-29" },
      compared: { from: "2027-02-01", to: "2027-02-28" },
      inProgress: false,
      unpaired: { current: ["2028-02-29"], compared: [] },
    });
    const next = await ask({
      measures: ["venta", "presupuesto"],
      by: [{ dimension: "fecha", level: "month" }],
      compare,
      filters: [between("2027-08-01", "2027-09-30")],
    });
    const months = await ask({
      measures: ["venta", "presupuesto"],
      by: [{ dimension: "fecha", level: "month" }],
      filters: [between("2026-08-01", "2026-09-30")],
    });
    expect(next.rows.map((row) => [plusYear(row[0], -1), row[2], row[6]])).toEqual(months.rows);
    expect(months.rows).toHaveLength(2);
  });

  it("del calendario no sale un día que no se ve, tampoco como el día con que se compara", async () => {
    const answer = await ask(
      {
        measures: ["lineas"],
        by: [{ dimension: "dia" }],
        compare: { kind: "shift", amount: 1, unit: "day" },
        filters: [between("2026-09-14", "2026-09-27")],
      },
      {
        model: withDays(A),
        setup: { policies: { calendario: byWeekday } },
        subject: weekdays("2", "3", "6"),
      },
    );
    const count = (from: string, to: string, ...days: number[]) =>
      lines().filter(
        (row) =>
          row.day >= from &&
          row.day <= to &&
          days.includes(Number(calendarDay().get(row.day)?.dia_semana)),
      ).length;
    // Tuesday and Saturday are compared with Monday and Friday, which are not seen.
    expect(answer.rows.map((row) => row.slice(0, 3))).toEqual([
      [2, count("2026-09-14", "2026-09-27", 2), 0],
      [3, count("2026-09-14", "2026-09-27", 3), count("2026-09-13", "2026-09-26", 2)],
      [6, count("2026-09-14", "2026-09-27", 6), 0],
    ]);
  });

  it("un momento cae en el día de la zona del modelo, también en el otro período", async () => {
    for (const config of [A, B]) {
      const options = { model: model(config) };
      const ours = {
        measures: ["boletas_total"],
        relations: ["momento"],
        by: [{ dimension: "fecha", level: "day" }],
      };
      const answer = await ask(
        { ...ours, filters: [between("2026-09-08", "2026-09-26")], compare: sevenDays },
        options,
      );
      const sums = new Map<string, number>();
      for (const row of data.records("ventas")) {
        const day = dayOfInstant(row.vendido_en as string, config.zone);
        if (day < "2026-09-01" || day > "2026-09-19") continue;
        sums.set(plus(day, 7), (sums.get(plus(day, 7)) ?? 0) + cents(row.total));
      }
      const got = answer.rows.flatMap((row) =>
        row[2] === null ? [] : [[String(row[0]), cents(row[2])] as const],
      );
      expect(new Map(got)).toEqual(sums);
      expect(sums.size).toBeGreaterThan(15);
    }
  });

  it("a figure that only reads a column looks at its value once per row (ADR 0479)", async () => {
    // The column already comes read: a layer of its own for the formula read it again in each row.
    const question = { measures: ["solo"], by: [{ dimension: "tienda" }] };
    const looks = async (formula: string) => {
      const answer = await ask(question, { model: withFormulas({ solo: formula }) });
      expect(answer.rows.length).toBeGreaterThan(1);
      const summed = must(statements.find(({ query }) => query.sql.includes("SUM(")));
      return summed.query.sql.split("scale(").length - 1;
    };
    expect(await looks("SUM([lineas].[importe_neto])")).toBe(1);
    // A calculation can give what is not a number: that one is looked at.
    expect(await looks("SUM([lineas].[importe_neto] * 2)")).toBe(2);
  });

  it("what a calculated column gives is not looked at again (ADR 0520)", async () => {
    // Only what its query brings has to be looked at. The source copies the formula in each place that names it.
    const formulaOf = (text: string) => {
      const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
      if (!parsed.ok) throw new Error(parsed.problem.reason);
      return parsed.formula;
    };
    const the = model(A, (m) => {
      m.dimensions.letra = { table: "tiendas", column: "letra" };
      m.measures.doble = {
        table: "lineas",
        value: { kind: "aggregate", agg: "sum", column: "doble" },
      };
    });
    const doble: DatasetColumn = plainColumn("doble", "decimal");
    const letra: DatasetColumn = plainColumn("letra", "text");
    const question = { measures: ["doble"], by: [{ dimension: "letra" }] };
    const looked = async (setup: Setup) => {
      const { rows } = await ask(question, { model: the, setup });
      const summed = must(statements.find(({ query }) => query.sql.includes("SUM(")));
      return { rows, scales: summed.query.sql.split("scale(").length - 1, sql: summed.query.sql };
    };
    const written = await looked({
      extra: { venta_lineas: [doble], tiendas: [letra] },
      queries: {
        venta_lineas: "select *, importe_neto * 2 as doble from ref.venta_lineas",
        tiendas: "select *, upper(left(nombre, 1)) as letra from ref.tiendas",
      },
    });
    const made = await looked({
      extra: {
        venta_lineas: [{ ...doble, formula: formulaOf("[importe_neto] * 2") }],
        tiendas: [{ ...letra, formula: formulaOf("UPPER(LEFT([nombre], 1))") }],
      },
    });
    expect(made.rows).toEqual(written.rows);
    expect(made.rows.length).toBeGreaterThan(1);
    expect([written.scales, made.scales]).toEqual([1, 1]);
    // And its text, where it is read: by its name.
    expect(made.sql).toMatch(/x\."letra" AS /);
  });

  it("knowing which snapshots there are does not look for repeated keys in all of them (ADR 0479)", async () => {
    // Looking for them orders every row of every snapshot. They are looked for in the ones the figure uses.
    const repeatedIn = (order: string): Setup => ({
      queries: {
        inventario: `select * from ref.inventario union all
          (select * from ref.inventario order by fecha ${order}, tienda_id, variante_id limit 1)`,
      },
    });
    const question = { measures: ["existencias"] };
    const clean = await ask(question);
    const looks = statements.filter(({ query }) => query.sql.includes("COUNT(*) OVER"));
    expect(statements.length).toBeGreaterThan(looks.length);
    expect(looks.every(({ query }) => query.sql.includes(" IN (CAST("))).toBe(true);
    // In the last snapshot, the one that is used, a repeated key still delivers nothing.
    expect(await reasonOf(ask(question, { setup: repeatedIn("desc") }))).toBe(
      "relation_key_not_unique",
    );
    // In the first one, which this figure does not read, it changes nothing.
    expect((await ask(question, { setup: repeatedIn("asc") })).rows).toEqual(clean.rows);
  });

  it("looking for repeated keys does not stop the source from sharing the query out (ADR 0482)", async () => {
    // With a window function in any of its tables, a single process reads them all.
    const question = { measures: ["venta"], by: [{ dimension: "region" }, { dimension: "marca" }] };
    expect((await ask(question)).rows.length).toBeGreaterThan(1);
    const summed = must(statements.find(({ query }) => query.sql.includes("SUM(")));
    expect(summed.query.sql).not.toContain("OVER (");
    // And each joined table is read once: it can be a query that takes long.
    expect(summed.query.sql).toContain("COUNT(*) > 1 THEN 1 ELSE 0 END AS p");
    expect(summed.query.sql.match(/LEFT JOIN/g)).toHaveLength(2);
  });

  it("a text the query calculates is calculated once per row, if nothing else filters (ADR 0479)", async () => {
    const the = model(B, (m) => {
      m.dimensions.moneda = { table: "pedidos", column: "moneda" };
      m.measures.cuantos = {
        table: "pedidos",
        value: { kind: "aggregate", agg: "sum", column: "unidades" },
      };
    });
    const closed = async (question: Record<string, unknown>) => {
      const answer = await ask({ measures: ["cuantos"], ...question }, { model: the });
      expect(answer.rows.length).toBeGreaterThan(0);
      const summed = must(statements.find(({ query }) => query.sql.includes("SUM(")));
      return { closed: summed.query.sql.includes("OFFSET 0"), answer };
    };
    const byText = { by: [{ dimension: "moneda" }] };
    const whole = await closed(byText);
    expect(whole.closed).toBe(true);
    // Without reading any text there is nothing to save.
    expect((await closed({})).closed).toBe(false);
    // With a condition the source may have an index for it: nothing is put in between.
    const [one] = whole.answer.rows;
    const only = { field: "moneda", op: "eq", value: one?.[0] };
    const filtered = await closed({ ...byText, filters: [only] });
    expect(filtered.closed).toBe(false);
    expect(filtered.answer.rows).toEqual([one]);
  });

  it("comparar no escribe una condición por cada día del rango", { timeout: 300_000 }, async () => {
    // An expression with thousands of branches is copied in each place that uses it, and the source
    // takes longer to prepare it than to add: with a year by day, half a minute.
    const branches = async (question: Record<string, unknown>) => {
      await ask(question, { model: withDays(A) });
      return total(statements, ({ query }) => query.sql.split("CASE WHEN").length - 1);
    };
    const added = async (question: Record<string, unknown>, filters: unknown[]) =>
      (await branches({ ...question, filters, compare: oneMonth })) -
      (await branches({ ...question, filters }));
    const cuts: { dimension: string; level?: string }[] = [
      ...["day", "week", "month", "periodo_comercial"].map((level) => ({
        dimension: "fecha",
        level,
      })),
      { dimension: "dia" },
    ];
    const days = 80;
    const long = between("2026-08-12", "2026-10-31");
    const decades = between("1970-01-01", "2059-12-31");
    for (const relations of [[], ["momento"]]) {
      const measures = [relations.length === 0 ? "lineas" : "boletas_total"];
      for (const by of cuts) {
        const question = { measures, relations, by: [by] };
        const short = await added(question, [between("2026-09-10", "2026-09-10")]);
        // The day of a moment is said by its edges, just as without comparing: one branch per day, and
        // inside it the guard of the datum. With dates, or by week or month, one per stretch is
        // enough.
        const byInstant = relations.length > 0 && by.level !== "week" && by.level !== "month";
        const most = byInstant ? 2 * days : 40;
        const more = (await added(question, [long])) - short;
        expect(more, JSON.stringify(question)).toBeLessThan(most);
        // The days asked for that have no rows are not written.
        const wide = (await added(question, [decades])) - short;
        expect(wide, JSON.stringify(question)).toBeLessThan(5 * most);
      }
    }
  });

  it("al comparar, una venta de un día que no había al preguntar no se pierde", {
    timeout: 300_000,
  }, async () => {
    const [first] = (await write("select min(fecha_negocio)::text as d from ref.venta_lineas")) as {
      d: string;
    }[];
    const start = must(first).d;
    const setup = async (): Promise<Setup> => ({
      queries: {
        venta_lineas: await copyOf(
          "venta_lineas",
          "lin_nueva",
          `fecha_negocio < date '${start}' + 5`,
        ),
      },
    });
    const arrives = `insert into ref.lin_nueva select * from ref.venta_lineas
      where fecha_negocio = date '${start}' + 8`;
    for (const level of ["day", "week", "month"]) {
      const question = {
        measures: ["lineas"],
        by: [{ dimension: "fecha", level }],
        filters: [between(plus(start, 7), plus(start, 7 + 9))],
        compare: sevenDays,
      };
      const options = { setup: await setup(), model: withDays(A) };
      const before = await ask(question, options);
      const during = await ask(question, {
        ...options,
        before: beforeSum(arrives, 1, "COUNT("),
      });
      expect(during.rows, level).toEqual((await ask(question, options)).rows);
      expect(during.rows, level).not.toEqual(before.rows);
    }
    // A rule that skips days: the one that arrives is nobody's pair, and is not added to the total.
    const rule = async () => ({
      kind: "calendar" as const,
      alignment: {
        pairs: new Map([[plus(start, 15), plus(start, 1)]]),
        range: { from: plus(start, 1), to: plus(start, 9) },
        contiguous: false,
      },
    });
    const only = {
      measures: ["lineas"],
      filters: [between(plus(start, 15), plus(start, 15))],
      compare: { kind: "rule", name: "la_mia" },
    };
    for (const days of [1, 2, 5]) {
      const queries = {
        venta_lineas: await copyOf(
          "venta_lineas",
          "lin_nueva",
          `fecha_negocio < date '${start}' + ${days}`,
        ),
      };
      const options = { setup: { queries }, rule };
      const before = await ask(only, options);
      // After the first count, when it is already known which days there are.
      const late = beforeSum(arrives, 2, "COUNT(");
      expect((await ask(only, { ...options, before: late })).rows, `${days}`).toEqual(before.rows);
    }
  });

  it("una tabla por mes se compara por meses, y si no calza dice por qué sin frenar su cifra", async () => {
    const months = await ask({
      measures: ["presupuesto"],
      compare: oneMonth,
      filters: [september],
    });
    const of = (month: string) =>
      total(
        data.records("presupuestos").filter((row) => row.mes === month),
        (row) => cents(row.importe),
      );
    expect(months.rows[0]?.slice(0, 2).map(cents)).toEqual([of("2026-09-01"), of("2026-08-01")]);
    const week = await ask({
      measures: ["presupuesto"],
      compare: sevenDays,
      filters: [september],
    });
    expect(cents(week.rows[0]?.[0])).toBe(of("2026-09-01"));
    expect(week.rows[0]?.slice(1)).toEqual([null, null, null]);
    expect(week.notices).toEqual([
      {
        code: "measure_not_available",
        measure: "presupuesto",
        reason: "grain_not_available",
        name: "fecha",
        compared: true,
      },
    ]);
  });

  it("una tabla por mes no se compara con dos meses que caen repartidos, y contar ahí no da cero", async () => {
    // August and September are 61 days, like June and July: the edges match, but not each month with
    // one.
    const counted = model(A, (m) => {
      m.measures.metas = { table: "presupuestos", value: { kind: "aggregate", agg: "count_rows" } };
    });
    const asked = { compare: { kind: "shift", amount: 61, unit: "day" } };
    const answer = await ask(
      { measures: ["metas"], ...asked, filters: [between("2026-08-01", "2026-09-30")] },
      { model: counted },
    );
    expect(answer.comparison?.compared).toEqual({ from: "2026-06-01", to: "2026-07-31" });
    const count = data
      .records("presupuestos")
      .filter((row) => ["2026-08-01", "2026-09-01"].includes(String(row.mes))).length;
    expect(count).toBeGreaterThan(0);
    expect(answer.rows).toEqual([[count, null, null, null]]);
    expect(answer.notices).toMatchObject([{ reason: "grain_not_available", compared: true }]);
  });

  it("lo que no se puede dar en ningún período, o no se ve entero, se dice una vez", async () => {
    const byDay = await ask({
      measures: ["lineas", "presupuesto"],
      by: [{ dimension: "fecha", level: "day" }],
      compare: oneMonth,
      filters: [september],
    });
    expect(byDay.notices).toEqual([
      {
        code: "measure_not_available",
        measure: "presupuesto",
        reason: "grain_not_available",
        name: "fecha",
      },
    ]);
    const some = await ask(
      { measures: ["venta"], compare: oneMonth, filters: [september] },
      { setup: BY_REGION, subject: holding([must(regions()[0])]) },
    );
    expect(some.notices.filter((one) => one.code === "restricted")).toHaveLength(1);
  });

  it("de lo que no es un número sale la cifra de antes, y ninguna resta", async () => {
    const dated = model(A, (m) => {
      const value = { kind: "aggregate" as const, agg: "max" as const, column: "fecha_negocio" };
      m.measures.ultima = { table: "lineas", value };
    });
    const answer = await ask(
      { measures: ["ultima"], compare: oneMonth, filters: [september] },
      { model: dated },
    );
    const last = (from: string, to: string) =>
      lines().reduce((max, { day }) => (day >= from && day <= to && day > max ? day : max), "");
    expect(answer.columns.map((one) => [one.name, one.type, one.part])).toEqual([
      ["ultima", "date", undefined],
      ["ultima", "date", "comparison"],
    ]);
    expect(answer.rows).toEqual([
      [last("2026-09-01", "2026-09-30"), last("2026-08-01", "2026-08-31")],
    ]);
  });

  it("varios filtros de la fecha se juntan, en cualquier orden", async () => {
    const day = { field: "fecha", op: "eq", value: "2026-09-09" };
    const wanted = {
      current: { from: "2026-09-09", to: "2026-09-09" },
      compared: { from: "2026-09-02", to: "2026-09-02" },
    };
    for (const filters of [
      [day, september],
      [september, day],
    ]) {
      const answer = await ask({ measures: ["lineas"], compare: sevenDays, filters });
      expect(answer.comparison).toMatchObject(wanted);
    }
  });

  it("un filtro del calendario deja fuera el día que sobra, y el que no se ve", async () => {
    const without = await ask(
      {
        measures: ["lineas"],
        compare: oneMonth,
        filters: [september, { field: "dia", op: "is_null" }],
      },
      { model: withDays(A) },
    );
    // 31 August is compared with none: it is not that its weekday is empty.
    expect(without.rows[0]?.slice(0, 2)).toEqual([0, 0]);
    const answer = await ask(
      {
        measures: ["lineas"],
        compare: oneMonth,
        filters: [september, { field: "dia", op: "between", value: [2, 5] }],
      },
      {
        model: withDays(A),
        setup: { policies: { calendario: byWeekday } },
        subject: weekdays("1", "2", "4", "6"),
      },
    );
    const of = (day: string) => Number(calendarDay().get(day)?.dia_semana);
    const seen = (day: string) => [1, 2, 4, 6].includes(of(day));
    const inside = (day: string) => seen(day) && of(day) >= 2 && of(day) <= 5;
    const before = lines().filter(({ day }) => {
      if (day < "2026-08-01" || day > "2026-08-30") return false;
      return seen(day) && inside(`2026-09-${day.slice(8)}`);
    });
    const now = lines().filter(
      ({ day }) => day >= "2026-09-01" && day <= "2026-09-30" && inside(day),
    );
    expect(before.length).toBeGreaterThan(0);
    expect(answer.rows[0]?.slice(0, 2)).toEqual([now.length, before.length]);
  });

  it("los primeros, el resto y la cifra de antes de cada uno salen del detalle", async () => {
    const answer = await ask({
      measures: ["compradores", "venta"],
      by: [{ dimension: "tienda" }],
      compare: oneMonth,
      filters: [september],
      sort: [{ field: "venta", direction: "desc" }],
      limit: { count: 3, rest: true },
    });
    const august = lines().filter((row) => row.day < "2026-09-01");
    const now = lines().filter((row) => row.day >= "2026-09-01" && row.day <= "2026-09-30");
    const top = answer.rows.slice(0, 3).map((row) => row[0]);
    const best = [...new Set(now.map((row) => row.tienda))]
      .map((one) => ({
        one,
        sum: total(
          now.filter((row) => row.tienda === one),
          (r) => r.cents,
        ),
      }))
      .sort((a, b) => b.sum - a.sum);
    expect(top).toEqual(best.slice(0, 3).map(({ one }) => one));
    answer.rows.forEach((row, i) => {
      const own = august.filter((one) =>
        i === answer.restRow ? !top.includes(one.tienda) : one.tienda === row[0],
      );
      expect(row[2]).toBe(must(MEASURES.compradores)(own));
      expect(cents(row[6])).toBe(must(MEASURES.venta)(own));
    });
    expect(answer.restRow).toBe(3);
  });

  describe("dentro de una fórmula", () => {
    const texts = {
      antes: "COMPARED([venta])",
      sube: "CHANGE([venta])",
      sube_ticket: "CHANGE([venta] / [boletas])",
      va_antes: "RUNNING(COMPARED([venta]))",
      usa: "[antes] * 2",
    };
    const names = Object.keys(texts);

    it("COMPARED y CHANGE dan la cuenta a mano, y no se comparan otra vez", async () => {
      const answer = await ask(
        {
          measures: ["venta", ...names, "parte"],
          by: [{ dimension: "tienda" }],
          compare: oneMonth,
          filters: [september],
        },
        { model: withFormulas({ ...texts, parte: "[venta] / TOTAL([venta])" }) },
      );
      expect(answer.columns.map((one) => one.name)).toEqual([
        "tienda",
        "venta",
        "venta",
        "venta",
        "venta",
        ...names,
        ...Array(4).fill("parte"),
      ]);
      const rows = details();
      const august = rows.filter((row) => row.day < "2026-09-01");
      const now = rows.filter((row) => row.day >= "2026-09-01" && row.day <= "2026-09-30");
      const net = (list: readonly Detail[]) => total(list, (row) => row.cents) / 100;
      const tickets = (list: readonly Detail[]) => new Set(list.map((row) => row.venta_id)).size;
      let sum = 0;
      for (const row of answer.rows) {
        const [a, b] = [now, august].map((list) => list.filter((one) => one.tienda === row[0]));
        const [mine = [], theirs = []] = [a, b];
        const [x, y] = [net(mine), net(theirs)];
        sum += y;
        const [p, q] = [x / tickets(mine), y / tickets(theirs)];
        const wanted = [y, (x - y) / Math.abs(y), (p - q) / Math.abs(q), sum, y * 2];
        wanted.forEach((value, i) => {
          expect(Number(row[5 + i]), `${row[0]} ${names[i]}`).toBeCloseTo(value, 6);
        });
        expect(row[4]).toBeCloseTo(Number(row[6]), 9);
        // A share is compared with the previous one, over the previous total.
        const parts = [x / net(now), y / net(august)] as const;
        const share = [...parts, parts[0] - parts[1], (parts[0] - parts[1]) / parts[1]];
        share.forEach((value, i) => {
          expect(Number(row[5 + names.length + i]), `parte ${i}`).toBeCloseTo(value, 9);
        });
      }
      expect(answer.rows.length).toBeGreaterThan(5);
    });

    it("sola, trae también las filas que solo tienen cifra ahora", async () => {
      // September 10 has no sales: the 17th has no before, and the 10th does.
      const answer = await ask(
        {
          measures: ["antes"],
          by: [{ dimension: "fecha", level: "day" }],
          compare: sevenDays,
          filters: [between("2026-09-10", "2026-09-17")],
        },
        { model: withFormulas(texts) },
      );
      expect(answer.rows).toHaveLength(8);
      expect(answer.rows.at(-1)).toEqual(["2026-09-17", null]);
      expect(answer.rows[0]?.[1]).not.toBeNull();
    });

    it("sin un período con que comparar, se dice y no frena lo demás", async () => {
      const the = withFormulas(texts);
      const answer = await ask({ measures: ["antes", "sube", "venta"] }, { model: the });
      expect(answer.rows[0]?.slice(0, 2)).toEqual([null, null]);
      expect(answer.rows[0]?.[2]).not.toBeNull();
      expect(answer.comparison).toBeNull();
      expect(answer.notices).toEqual(
        ["antes", "sube"].map((measure) => ({
          code: "measure_not_available",
          measure,
          reason: "comparison_required",
          name: null,
        })),
      );
      await expect(ask({ measures: ["usa"] }, { model: the })).rejects.toMatchObject({
        details: { reason: "comparison_required" },
      });
    });

    it("sin moneda pedida va por moneda, y trae las que solo hubo antes", async () => {
      const gone = must(
        data
          .records("pedidos_exterior")
          .map((row) => row.moneda as string | null)
          .find((one) => one !== null),
      );
      const setup: Setup = {
        queries: {
          pedidos_exterior: `select * from ref.pedidos_exterior
            where fecha_local < '2026-09-01' or moneda <> '${gone}'`,
        },
      };
      const answer = await ask(
        { measures: ["pedidos", "sube"], compare: oneMonth, filters: [september] },
        { setup, model: withFormulas({ sube: "CHANGE([pedidos])" }) },
      );
      const at = (name: string, part?: string) =>
        answer.columns.findIndex(
          (one) =>
            one.name === name && one.part === part && (one.currency ?? one.splitCurrency) === gone,
        );
      const [row = []] = answer.rows;
      expect(row[at("pedidos", "comparison")]).not.toBeNull();
      expect(answer.columns[at("pedidos", "change")]).toEqual({
        name: "pedidos",
        role: "measure",
        type: "float",
        part: "change",
        splitCurrency: gone,
      });
      answer.columns.forEach((one, i) => {
        if (one.name !== "pedidos" || one.part !== "change") return;
        const same = answer.columns.findIndex(
          (two) => two.name === "sube" && two.splitCurrency === one.splitCurrency,
        );
        if (row[i] === null) expect(row[same]).toBeNull();
        else expect(Number(row[same])).toBeCloseTo(Number(row[i]), 9);
      });
    });
  });

  it("una moneda que solo hubo antes no impide ordenar por la cifra de ahora", async () => {
    const codes = [
      ...new Set(data.records("pedidos_exterior").flatMap((row) => (row.moneda as string) ?? [])),
    ].sort();
    expect(codes.length).toBeGreaterThan(1);
    const setup: Setup = {
      queries: {
        pedidos_exterior: `select * from ref.pedidos_exterior
          where fecha_local < '2026-09-01' or moneda = '${codes[0]}'`,
      },
    };
    const by = [{ dimension: "fecha", level: "week" }];
    const formulas = { doble: "[pedidos] * 2", cambio: "CHANGE([pedidos])" };
    for (const name of ["pedidos", "doble", "cambio"]) {
      const question = {
        measures: [name],
        by,
        filters: [september],
        sort: [{ field: name, direction: "desc" }],
        limit: { count: 3, rest: false },
      };
      const options = { setup, model: withFormulas(formulas) };
      if (name === "cambio") {
        // The before is inside the formula, and in the currency that is no longer there it comes
        // out empty.
        const answer = await ask({ ...question, compare: oneMonth }, options);
        const { rows } = await ask(
          { ...question, sort: [], limit: undefined, compare: oneMonth },
          options,
        );
        const mine = answer.columns.findIndex((one) => one.splitCurrency === codes[0]);
        const values = rows.map((row) => row[mine] as number | null);
        const some = values.filter((value) => value !== null).sort((a, b) => b - a);
        expect(some.length).toBeGreaterThan(2);
        expect(answer.rows.map((row) => row[mine])).toEqual(some.slice(0, 3));
        continue;
      }
      const alone = await ask(question, options);
      expect(alone.rows).toHaveLength(3);
      const answer = await ask({ ...question, compare: oneMonth }, options);
      const mine = answer.columns.findIndex(
        (one) => one.name === name && one.part === undefined && one.currency === codes[0],
      );
      expect(answer.rows.map((row) => [row[0], row[mine]])).toEqual(alone.rows);
      expect(answer.columns.some((one) => one.currency === codes[1])).toBe(true);
      // With two currencies in the question's period there is still no order.
      expect(
        await reasonOf(ask({ ...question, compare: oneMonth }, { model: options.model })),
      ).toBe("mixed_units");
    }
  });

  describe("una regla guardada", () => {
    const compare = { kind: "rule", name: "la_mia" };
    const question = {
      measures: ["lineas"],
      compare,
      filters: [between("2026-09-14", "2026-09-16")],
    };
    const count = (...days: string[]) => lines().filter((row) => days.includes(row.day)).length;

    it("un desplazamiento vale como uno escrito, y se pide con el rango ya resuelto", async () => {
      const calls: unknown[] = [];
      const answer = await ask(question, {
        rule: async (...args) => {
          calls.push(args);
          return { kind: "shift", amount: 7, unit: "day" };
        },
      });
      expect(calls).toEqual([["la_mia", { from: "2026-09-14", to: "2026-09-16" }]]);
      expect(answer.rows[0]?.[1]).toBe(count("2026-09-07", "2026-09-08", "2026-09-09"));
    });

    it("un calendario propio compara cada día con el que dice, y con ninguno más", async () => {
      const pairs = new Map([
        ["2026-09-14", "2026-08-03"],
        ["2026-09-15", "2026-08-20"],
        ["2026-09-16", "2026-08-05"],
      ]);
      const rule = async () => ({
        kind: "calendar" as const,
        alignment: {
          pairs,
          range: { from: "2026-08-03", to: "2026-08-20" },
          contiguous: false,
        },
      });
      const whole = await ask(question, { rule });
      expect(whole.rows[0]?.[1]).toBe(count(...pairs.values()));
      expect(whole.comparison?.unpaired).toEqual({ current: [], compared: [] });
      const month = await ask(
        { ...question, by: [{ dimension: "fecha", level: "month" }] },
        { rule },
      );
      expect(month.rows.map((row) => row.slice(0, 3))).toEqual([
        ["2026-09-01", count(...pairs.keys()), count(...pairs.values())],
      ]);
      const days = await ask({ ...question, by: [{ dimension: "fecha", level: "day" }] }, { rule });
      expect(days.rows.map((row) => row.slice(0, 3))).toEqual(
        [...pairs].map(([day, pair]) => [day, count(day), count(pair)]),
      );
      // The last snapshot is that of the last day that has a pair, not that of the last of the
      // range.
      const stock = await ask({ ...question, measures: ["existencias"] }, { rule });
      const alone = await ask({
        measures: ["existencias"],
        filters: [between("2026-08-20", "2026-08-20")],
      });
      expect(stock.rows[0]?.[1]).toBe(alone.rows[0]?.[0]);
    });

    it("una que no existe se dice", async () => {
      await expect(ask(question)).rejects.toMatchObject({
        details: { reason: "rule_not_found", name: "la_mia" },
      });
    });
  });

  it("el rango sale de los filtros de la fecha común, con principio y fin", async () => {
    const compare = sevenDays;
    const rangeOf = async (...filters: Record<string, unknown>[]) =>
      (await ask({ measures: ["lineas"], compare, filters })).comparison?.current;
    const date = (op: string, value: unknown) => ({ field: "fecha", op, value });
    const wanted = { from: "2026-09-02", to: "2026-09-09" };
    expect(await rangeOf(date("gte", "2026-09-02"), date("lte", "2026-09-09"))).toEqual(wanted);
    expect(await rangeOf(date("gt", "2026-09-01"), date("lt", "2026-09-10"))).toEqual(wanted);
    expect(await rangeOf(september, date("eq", "2026-09-09"))).toEqual({
      from: "2026-09-09",
      to: "2026-09-09",
    });
    // A reversed range has no days: it compares nothing, and does not fail.
    expect(await rangeOf(date("gte", "2026-09-09"), date("lte", "2026-09-02"))).toEqual({
      from: "2026-09-09",
      to: "2026-09-02",
    });
    for (const filters of [[], [date("gte", "2026-09-02")], [date("lt", "2026-09-02")]]) {
      expect(await reasonOf(rangeOf(...filters))).toBe("range_not_chosen");
    }
    // The dates were chosen, but of another date: saying that they are missing would not help.
    const columns = {
      _otra: { kind: "dimension", table: "lineas", column: "fecha_negocio", date: true },
    };
    const other = { field: "_otra", op: "between", value: ["2026-09-02", "2026-09-09"] };
    const asked = { columns, measures: ["lineas"], compare, filters: [other] };
    expect(await reasonOf(ask(asked))).toBe("range_of_another_date");
    for (const filter of [
      date("in", ["2026-09-02", "2026-09-04"]),
      date("ne", "2026-09-04"),
      date("gte", "2026-09-04T10:00:00"),
      { field: "fecha", op: "not_null" },
    ]) {
      expect(await reasonOf(rangeOf(september, filter))).toBe("date_filter_not_comparable");
    }
  });

  it("la fecha de la tabla con otro nombre también mira el día con que se compara", async () => {
    const named = model(A, (m) => {
      m.dimensions.dia_venta = {
        table: "lineas",
        column: "fecha_negocio",
        date: "local",
      };
      m.dimensions.vendida = { table: "ventas", column: "vendido_en", date: "instant" };
      m.measures.cuantas = { table: "ventas", value: { kind: "aggregate", agg: "count_rows" } };
    });
    const answer = await ask(
      {
        measures: ["lineas"],
        by: [{ dimension: "dia_venta" }],
        compare: sevenDays,
        filters: [september, { field: "dia_venta", op: "lte", value: "2026-09-03" }],
      },
      { model: named },
    );
    const count = (day: string) => lines().filter((row) => row.day === day).length;
    expect(answer.rows.map((row) => row.slice(0, 3))).toEqual(
      ["2026-09-01", "2026-09-02", "2026-09-03"].map((day) => [
        day,
        count(day),
        count(plus(day, -7)),
      ]),
    );
    // The other side: the previous rows are earlier than the day asked for, and count the same.
    const late = await ask(
      {
        measures: ["lineas"],
        by: [{ dimension: "fecha", level: "day" }],
        compare: sevenDays,
        filters: [september, { field: "dia_venta", op: "gte", value: "2026-09-20" }],
      },
      { model: named },
    );
    expect(late.rows.slice(0, 2).map((row) => row.slice(0, 3))).toEqual(
      ["2026-09-20", "2026-09-21"].map((day) => [day, count(day), count(plus(day, -7))]),
    );
    // A loose moment has nothing to compare with.
    const moment = await ask(
      {
        measures: ["cuantas"],
        relations: ["momento"],
        by: [{ dimension: "vendida" }],
        compare: sevenDays,
        filters: [between("2026-09-08", "2026-09-08")],
      },
      { model: named },
    );
    expect(moment.notices).toEqual([
      {
        code: "measure_not_available",
        measure: "cuantas",
        reason: "grain_not_available",
        name: "vendida",
        compared: true,
      },
    ]);
    const exact = { field: "vendida", op: "lte", value: "2026-09-08T10:00:00Z" };
    expect(
      await reasonOf(
        ask(
          {
            measures: ["cuantas"],
            relations: ["momento"],
            compare: sevenDays,
            filters: [between("2026-09-08", "2026-09-08"), exact],
          },
          { model: named },
        ),
      ),
    ).toBe("date_filter_not_comparable");
  });
});

describe("how far the other period goes, and the order by what changed (ADR 0431)", () => {
  const during = (from: string, to: string) => ({
    field: "fecha",
    op: "between",
    value: [from, to],
  });
  const september = during("2026-09-01", "2026-09-30");
  const oneMonth = { kind: "shift", amount: 1, unit: "month" };
  const net = (from: string, to: string, where: (row: Line) => boolean = () => true) =>
    total(
      lines().filter((row) => row.day >= from && row.day <= to && where(row)),
      (row) => row.cents,
    );
  /** The sales loaded up to that day: as a source is in the middle of a month. */
  const loadedUntil = (day: string): Setup => ({
    queries: { venta_lineas: `select * from ref.venta_lineas where fecha_negocio <= '${day}'` },
  });
  const middle = { now: "2026-09-15T18:00:00Z" };

  it("up to the same point, the other period stops on the day that corresponds to today", async () => {
    const question = { measures: ["venta"], compare: oneMonth, filters: [september] };
    const setup = loadedUntil("2026-09-15");
    const whole = await ask(question, { ...middle, setup });
    const same = await ask({ ...question, until: "same_point" }, { ...middle, setup });
    const [now, before] = [net("2026-09-01", "2026-09-15"), net("2026-08-01", "2026-08-15")];
    expect(cents(whole.rows[0]?.[1])).toBe(net("2026-08-01", "2026-08-31"));
    expect([cents(same.rows[0]?.[0]), cents(same.rows[0]?.[1])]).toEqual([now, before]);
    expect(same.comparison).toMatchObject({
      against: "shift",
      current: { from: "2026-09-01", to: "2026-09-30" },
      compared: { from: "2026-08-01", to: "2026-08-15" },
      inProgress: true,
      samePoint: true,
    });
    expect(whole.comparison).not.toHaveProperty("samePoint");
  });

  it.each([
    ["a whole month", september],
    ["the month up to today", during("2026-09-01", "2026-09-15")],
  ])("the same point is the last day with data, in %s (ADR 0470)", async (_, chosen) => {
    // It is the 15th, and what was sold that day has not been loaded: 14 days against 14.
    const question = {
      measures: ["venta", "boletas"],
      compare: oneMonth,
      filters: [chosen],
      until: "same_point",
    };
    const answer = await ask(question, { ...middle, setup: loadedUntil("2026-09-14") });
    expect([cents(answer.rows[0]?.[0]), cents(answer.rows[0]?.[1])]).toEqual([
      net("2026-09-01", "2026-09-14"),
      net("2026-08-01", "2026-08-14"),
    ]);
    expect(answer.comparison).toMatchObject({
      compared: { from: "2026-08-01", to: "2026-08-14" },
      inProgress: true,
      samePoint: true,
    });
    // By day, the one before does not go on past them either.
    const daily = { ...question, measures: ["venta"], by: [{ dimension: "fecha", level: "day" }] };
    const days = await ask(daily, { ...middle, setup: loadedUntil("2026-09-14") });
    const before = days.rows.flatMap((row) => (row[2] === null ? [] : [cents(row[2])]));
    expect(before.reduce((sum, one) => sum + one, 0)).toBe(net("2026-08-01", "2026-08-14"));
  });

  it("with nothing loaded in the period, it stops at today", async () => {
    const answer = await ask(
      { measures: ["venta"], compare: oneMonth, filters: [september], until: "same_point" },
      { ...middle, setup: loadedUntil("2026-08-31") },
    );
    expect(answer.rows[0]?.[0]).toBeNull();
    expect(cents(answer.rows[0]?.[1])).toBe(net("2026-08-01", "2026-08-15"));
  });

  it("each table stops at its own last day, and the period that is told is the longest", async () => {
    const photos = data.records("inventario").map((row) => row.fecha as string);
    const [first, last] = [must(photos.sort()[0]), must(photos.sort().at(-1))];
    const to = plus(last, 1);
    const days = Math.round((utc(to).getTime() - utc(first).getTime()) / 86_400_000);
    const answer = await ask(
      {
        measures: ["venta", "existencias"],
        compare: { kind: "shift", amount: 7, unit: "day" },
        filters: [during(plus(to, -3), to)],
        until: "same_point",
      },
      { now: `${to}T18:00:00Z`, setup: loadedUntil(plus(last, -1)) },
    );
    expect(days).toBeGreaterThan(10);
    expect(cents(answer.rows[0]?.[1])).toBe(net(plus(to, -10), plus(last, -8)));
    expect(answer.comparison).toMatchObject({
      compared: { from: plus(to, -10), to: plus(last, -7) },
    });
  });

  it("of a period that has already ended, it changes nothing", async () => {
    const question = {
      measures: ["venta"],
      by: [{ dimension: "tienda" }],
      compare: oneMonth,
      filters: [september],
    };
    const later = { now: "2026-10-20T12:00:00Z" };
    expect(await ask({ ...question, until: "same_point" }, later)).toEqual(
      await ask(question, later),
    );
  });

  it("does not compare a table that already has rows of days to come, and says so", async () => {
    const answer = await ask(
      { measures: ["venta"], compare: oneMonth, filters: [september], until: "same_point" },
      middle,
    );
    // The figure of the period is right; what it would be compared with is not the same days.
    expect(cents(answer.rows[0]?.[0])).toBe(net("2026-09-01", "2026-09-30"));
    expect(answer.rows[0]?.slice(1)).toEqual([null, null, null]);
    expect(answer.notices).toContainEqual({
      code: "measure_not_available",
      measure: "venta",
      reason: "after_today",
      name: null,
      compared: true,
    });
  });

  it.each(["comparison", "difference", "change"] as const)(
    "orders by the %s, and keeps the ones that come first with a limit",
    async (part) => {
      const question = {
        measures: ["venta"],
        by: [{ dimension: "tienda" }],
        compare: oneMonth,
        filters: [september],
      };
      const at = { comparison: 2, difference: 3, change: 4 }[part];
      const all = await ask(question);
      const byHand = all.rows
        .filter((row) => row[at] !== null)
        .map((row) => ({ name: row[0], value: Number(row[at]) }))
        .sort((a, b) => b.value - a.value);
      expect(new Set(byHand.map((one) => one.value)).size).toBe(byHand.length);
      const sort = [{ field: "venta", direction: "desc", part }];
      const first = await ask({ ...question, sort, limit: { count: 4, rest: true } });
      expect(first.rows.slice(0, 4).map((row) => row[0])).toEqual(
        byHand.slice(0, 4).map((one) => one.name),
      );
      const figure = [...all.rows].sort((a, b) => Number(b[1]) - Number(a[1]));
      expect(byHand.map((one) => one.name)).not.toEqual(figure.map((row) => row[0]));
    },
  );

  it("without comparing, the order by what changed is the one by the figure", async () => {
    const question = { measures: ["venta"], by: [{ dimension: "tienda" }], filters: [september] };
    const order = { field: "venta", direction: "desc" };
    const plain = await ask({ ...question, sort: [order] });
    expect((await ask({ ...question, sort: [{ ...order, part: "change" }] })).rows).toEqual(
      plain.rows,
    );
  });
});

describe("the sets of a model (ADR 0430)", () => {
  const between = (from: string, to: string) => ({
    field: "fecha",
    op: "between",
    value: [from, to],
  });
  const september = between("2026-09-01", "2026-09-30");
  const oneMonth = { kind: "shift", amount: 1, unit: "month" };
  const weekBefore = { kind: "shift", amount: 7, unit: "day" };
  const august = (row: Line) => row.day >= "2026-08-01" && row.day < "2026-09-01";
  const inSeptember = (row: Line) => row.day >= "2026-09-01" && row.day < "2026-10-01";
  const net = (rows: readonly Line[]) => total(rows, (row) => row.cents);
  const storesOf = (rows: readonly Line[]) => new Set(rows.flatMap((row) => row.tienda ?? []));
  const both = (a: readonly Line[], b: readonly Line[]) => {
    const other = storesOf(b);
    return new Set([...storesOf(a)].filter((store) => other.has(store)));
  };
  const numberOf = (store: string) =>
    must(data.records("tiendas").find((row) => row.nombre === store)).tienda_id;
  /** The stores by name: the first had not opened in August, the second closed in September. */
  const named = () => [...storesOf(lines())].sort();
  const opened = () => must(named()[0]);
  const closed = () => must(named()[1]);

  /** The sales as the source gives them, without the ones of `gone`. Some have no store: those stay. */
  const without = (gone: string): Setup => ({
    queries: { venta_lineas: `select * from ref.venta_lineas where (${gone}) is not true` },
  });
  const moving = (): Setup =>
    without(
      `(tienda_id = ${numberOf(opened())} and fecha_negocio < '2026-09-01') or
       (tienda_id = ${numberOf(closed())} and fecha_negocio >= '2026-09-01')`,
    );
  const moved = () =>
    lines().filter(
      (row) =>
        !(row.tienda === opened() && row.day < "2026-09-01") &&
        !(row.tienda === closed() && row.day >= "2026-09-01"),
    );

  const withSets = (
    texts: Record<string, string> = {},
    change: (m: DataModel) => void = () => {},
    atLeastDays?: number,
  ) =>
    withFormulas(texts, A, (m) => {
      m.sets = {
        comparables: {
          dimension: "tienda",
          has: "lineas",
          ...(atLeastDays === undefined ? {} : { atLeastDays }),
        },
      };
      m.measures.venta_comparable = { ...must(m.measures.venta), sets: ["comparables"] };
      change(m);
    });

  it("a measure with a set goes next to the same one without it", async () => {
    const rows = moved();
    const [now, before] = [rows.filter(inSeptember), rows.filter(august)];
    const stores = both(now, before);
    expect(stores.has(opened()) || stores.has(closed())).toBe(false);
    expect(stores.size).toBeGreaterThan(5);
    const inside = (list: readonly Line[]) => list.filter((row) => stores.has(row.tienda ?? ""));
    const answer = await ask(
      { measures: ["venta", "venta_comparable"], compare: oneMonth, filters: [september] },
      { model: withSets(), setup: moving() },
    );
    const [row = []] = answer.rows;
    expect(cents(row[0])).toBe(net(now));
    expect(cents(row[1])).toBe(net(before));
    expect(cents(row[4])).toBe(net(inside(now)));
    expect(cents(row[5])).toBe(net(inside(before)));
    expect(net(inside(now))).not.toBe(net(now));
    expect(row[7]).toBeCloseTo(net(inside(now)) / net(inside(before)) - 1, 9);
    expect(answer.sets).toEqual([{ name: "comparables", values: stores.size }]);
  });

  it("asked by the question, every measure looks at it, also cut and with a rest row", async () => {
    const rows = moved();
    const stores = both(rows.filter(inSeptember), rows.filter(august));
    const now = rows.filter(inSeptember).filter((row) => stores.has(row.tienda ?? ""));
    const answer = await ask(
      {
        measures: ["venta", "parte"],
        sets: ["comparables"],
        by: [{ dimension: "tienda" }],
        compare: oneMonth,
        filters: [september],
        sort: [{ field: "venta", direction: "desc" }],
        limit: { count: 3, rest: true },
      },
      {
        model: withSets({ parte: "[venta] / TOTAL([venta])" }),
        setup: moving(),
      },
    );
    expect(answer.rowsBeforeLimit).toBe(stores.size);
    expect(answer.rows.map((row) => row[0])).not.toContain(opened());
    expect(total(answer.rows, (row) => cents(row[1]))).toBe(net(now));
    expect(total(answer.rows, (row) => Number(row[5]))).toBeCloseTo(1, 9);
  });

  it("if its table cannot be compared up to the same point, nobody is said to be out of it", async () => {
    const asked = {
      measures: ["venta", "venta_comparable"],
      compare: oneMonth,
      filters: [september],
      until: "same_point",
    };
    const answer = await ask(asked, { model: withSets(), now: "2026-09-15T18:00:00Z" });
    expect(cents(answer.rows[0]?.[0])).toBe(net(lines().filter(inSeptember)));
    expect(answer.rows[0]?.[4]).toBeNull();
    expect(answer.notices).toContainEqual({
      code: "measure_not_available",
      measure: "venta_comparable",
      reason: "after_today",
      name: "comparables",
    });
    expect(answer).not.toHaveProperty("sets");
  });

  it("which stores are in it does not depend on the other filters", async () => {
    const rows = moved();
    const stores = both(rows.filter(inSeptember), rows.filter(august));
    // A store in the set did not sell this brand in August, and sold others.
    const late = must([...stores].sort()[0]);
    const brand = must(
      rows.find((row) => row.tienda === late && inSeptember(row) && row.marca !== null)?.marca,
    );
    const { marca_id } = must(data.records("marcas").find((row) => row.nombre === brand));
    const query = must(must(moving().queries).venta_lineas);
    const setup: Setup = {
      queries: {
        venta_lineas: `${query} and (tienda_id = ${numberOf(late)} and marca_id = ${marca_id}
          and fecha_negocio < '2026-09-01') is not true`,
      },
    };
    const wanted = rows.filter(
      (row) => inSeptember(row) && row.marca === brand && stores.has(row.tienda ?? ""),
    );
    const answer = await ask(
      {
        measures: ["venta_comparable"],
        compare: oneMonth,
        filters: [september, { field: "marca", op: "eq", value: brand }],
      },
      { model: withSets(), setup },
    );
    expect(wanted.some((row) => row.tienda === late)).toBe(true);
    expect(cents(answer.rows[0]?.[0])).toBe(net(wanted));
    expect(answer.sets).toEqual([{ name: "comparables", values: stores.size }]);
  });

  it("inside a formula, the same measure counts with the set and without it", async () => {
    const rows = moved();
    const [now, before] = [rows.filter(inSeptember), rows.filter(august)];
    const stores = both(now, before);
    const inside = (list: readonly Line[]) => list.filter((row) => stores.has(row.tienda ?? ""));
    const tickets = (list: readonly Line[]) => new Set(list.map((row) => row.venta_id)).size;
    const the = withSets(
      {
        ticket: "[venta] / [boletas]",
        cuanto: "[venta_comparable] / [venta]",
        sube: "CHANGE([venta_comparable])",
        suma: "[ticket_comparable] - [ticket]",
      },
      (m) => {
        // It is of its own by using another one: all that goes in below is of the set.
        m.measures.ticket_comparable = { ...formulaMeasure("[ticket]"), sets: ["comparables"] };
      },
    );
    const answer = await ask(
      {
        measures: ["cuanto", "sube", "ticket_comparable", "suma"],
        compare: oneMonth,
        filters: [september],
      },
      { model: the, setup: moving() },
    );
    const ticket = (list: readonly Line[]) => net(list) / 100 / tickets(list);
    const at = (name: string, part?: string) =>
      Number(
        answer.rows[0]?.[answer.columns.findIndex((one) => one.name === name && one.part === part)],
      );
    expect(at("cuanto")).toBeCloseTo(net(inside(now)) / net(now), 9);
    expect(at("cuanto", "comparison")).toBeCloseTo(net(inside(before)) / net(before), 9);
    expect(at("sube")).toBeCloseTo(net(inside(now)) / net(inside(before)) - 1, 9);
    expect(at("ticket_comparable")).toBeCloseTo(ticket(inside(now)), 6);
    expect(at("suma")).toBeCloseTo(ticket(inside(now)) - ticket(now), 6);
  });

  it("without comparing, they are those that have a figure in the period", async () => {
    const answer = await ask(
      { measures: ["venta_comparable"], filters: [september] },
      { model: withSets(), setup: moving() },
    );
    // A sale without a store is of none of them.
    const now = moved().filter((row) => inSeptember(row) && row.tienda !== null);
    expect(cents(answer.rows[0]?.[0])).toBe(net(now));
    expect(answer.sets).toEqual([{ name: "comparables", values: storesOf(now).size }]);
  });

  describe("in another period than its figures (ADR 0467)", () => {
    const among = { against: oneMonth };
    const periods = () => {
      const rows = moved();
      const [now, before] = [rows.filter(inSeptember), rows.filter(august)];
      const inside = (list: readonly Line[], stores: ReadonlySet<string>) =>
        list.filter((row) => stores.has(row.tienda ?? ""));
      return { rows, now, before, inside };
    };

    it("a figure that is not compared is of those in both, and is still not compared", async () => {
      const { now, before, inside } = periods();
      const stores = both(now, before);
      const question = { measures: ["venta"], sets: ["comparables"], filters: [september] };
      const options = { model: withSets(), setup: moving() };
      const answer = await ask({ ...question, setsPeriod: among }, options);
      expect(answer.columns.map((one) => one.part)).toEqual([undefined]);
      expect(answer.comparison).toBeNull();
      expect(cents(answer.rows[0]?.[0])).toBe(net(inside(now, stores)));
      expect(answer.sets).toEqual([{ name: "comparables", values: stores.size }]);
      // Without saying it they are others: the one that opened this month is in too.
      const alone = await ask(question, options);
      expect(cents(alone.rows[0]?.[0])).toBe(net(inside(now, storesOf(now))));
      expect(alone.rows).not.toEqual(answer.rows);
    });

    it("also for the set of a measure, and next to one that looks at everything", async () => {
      const { now, before, inside } = periods();
      const answer = await ask(
        { measures: ["venta", "venta_comparable"], filters: [september], setsPeriod: among },
        { model: withSets(), setup: moving() },
      );
      expect(answer.rows[0]?.map(cents)).toEqual([net(now), net(inside(now, both(now, before)))]);
    });

    it("compared with one period, and with the stores of another", async () => {
      const { rows, now, before, inside } = periods();
      const stores = both(now, before);
      const earlier = rows.filter((row) => row.day >= "2026-08-25" && row.day <= "2026-09-23");
      const answer = await ask(
        {
          measures: ["venta"],
          sets: ["comparables"],
          compare: weekBefore,
          filters: [september],
          setsPeriod: among,
        },
        { model: withSets(), setup: moving() },
      );
      expect(cents(answer.rows[0]?.[0])).toBe(net(inside(now, stores)));
      expect(cents(answer.rows[0]?.[1])).toBe(net(inside(earlier, stores)));
      expect(answer.comparison?.compared).toEqual({ from: "2026-08-25", to: "2026-09-23" });
      expect(answer.sets).toEqual([{ name: "comparables", values: stores.size }]);
    });

    it("in none, they are those of the period asked for, whatever it is compared with", async () => {
      const { now } = periods();
      const answer = await ask(
        {
          measures: ["venta"],
          sets: ["comparables"],
          compare: oneMonth,
          filters: [september],
          setsPeriod: { against: null },
        },
        { model: withSets(), setup: moving() },
      );
      expect(answer.sets).toEqual([{ name: "comparables", values: storesOf(now).size }]);
    });

    it("looking before, the other period is that of the days asked for", async () => {
      const { rows, now, before, inside } = periods();
      const stores = both(now, before);
      const answer = await ask(
        {
          measures: ["venta"],
          sets: ["comparables"],
          by: [{ dimension: "fecha", level: "month" }],
          filters: [september],
          before: { amount: 2 },
          setsPeriod: among,
        },
        { model: withSets(), setup: moving() },
      );
      const since = rows.filter((row) => row.day >= "2026-07-01" && row.day <= "2026-09-30");
      expect(total(answer.rows, (row) => cents(row[1]))).toBe(net(inside(since, stores)));
      expect(answer.sets).toEqual([{ name: "comparables", values: stores.size }]);
    });

    it("one that shows all its history is of those in the days said apart, and of their other ones", async () => {
      const { rows, now, before, inside } = periods();
      const during = ["2026-09-01", "2026-09-30"];
      const question = { measures: ["venta"], sets: ["comparables"] };
      const options = { model: withSets(), setup: moving() };
      const answer = await ask({ ...question, setsPeriod: { during, ...among } }, options);
      const stores = both(now, before);
      expect(cents(answer.rows[0]?.[0])).toBe(net(inside(rows, stores)));
      expect(answer.sets).toEqual([{ name: "comparables", values: stores.size }]);
      expect(stores.size).toBeLessThan(storesOf(rows).size);
      // With no other period, those of these days.
      const only = await ask({ ...question, setsPeriod: { during, against: null } }, options);
      expect(only.sets).toEqual([{ name: "comparables", values: storesOf(now).size }]);
    });

    it("one with days of its own is of those in the days said apart", async () => {
      const { now, before, inside } = periods();
      const answer = await ask(
        {
          measures: ["venta"],
          sets: ["comparables"],
          filters: [{ field: "fecha", op: "between", value: ["2026-08-01", "2026-08-31"] }],
          setsPeriod: { during: ["2026-09-01", "2026-09-30"], ...among },
        },
        { model: withSets(), setup: moving() },
      );
      expect(cents(answer.rows[0]?.[0])).toBe(net(inside(before, both(now, before))));
    });

    it("without a period to move, only what depends on the set goes empty, and it is said", async () => {
      const answer = await ask(
        { measures: ["venta", "venta_comparable"], setsPeriod: among },
        { model: withSets(), setup: moving() },
      );
      expect(cents(answer.rows[0]?.[0])).toBe(net(moved()));
      expect(answer.rows[0]?.[1]).toBeNull();
      expect(answer.notices).toContainEqual({
        code: "measure_not_available",
        measure: "venta_comparable",
        reason: "set_not_available",
        name: "comparables",
      });
    });
  });

  describe("looking before the days asked for (ADR 0457)", () => {
    const byWeek = (day: string) => {
      const date = new Date(`${day}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
      return date.toISOString().slice(0, 10);
    };
    const sums = (rows: readonly Line[], key: (row: Line) => string) => {
      const found = new Map<string, number>();
      for (const row of rows) found.set(key(row), (found.get(key(row)) ?? 0) + row.cents);
      return [...found].sort(([x], [y]) => (x < y ? -1 : 1));
    };
    const got = (answer: DataModelAnswer) =>
      answer.rows.map((row) => [String(row[0]).slice(0, 10), cents(row[1])]);
    const cut = (level: string) => [{ dimension: "fecha", level }];

    it("brings as many periods more, of those it is cut by, and says which days were asked for", async () => {
      const months = await ask({
        measures: ["venta"],
        by: cut("month"),
        filters: [september],
        before: { amount: 1 },
      });
      const upTo = lines().filter((row) => row.day >= "2026-08-01" && row.day <= "2026-09-30");
      expect(got(months)).toEqual(sums(upTo, (row) => `${row.day.slice(0, 7)}-01`));
      expect(months.before).toEqual({
        current: { from: "2026-09-01", to: "2026-09-30" },
        from: "2026-08-01",
      });
      // September starts on a Tuesday: the first week is whole, and so is the one it starts in.
      const weeks = await ask({
        measures: ["venta"],
        by: cut("week"),
        filters: [september],
        before: { amount: 2 },
      });
      const since = lines().filter((row) => row.day >= "2026-08-17" && row.day <= "2026-09-30");
      expect(got(weeks)).toEqual(sums(since, (row) => byWeek(row.day)));
      expect(weeks.before?.from).toBe("2026-08-17");
    });

    it("with a unit of its own, it looks back that long whatever it is cut by", async () => {
      const days = await ask({
        measures: ["venta"],
        by: cut("day"),
        filters: [between("2026-09-28", "2026-09-30")],
        before: { amount: 1, unit: "month" },
      });
      const since = lines().filter((row) => row.day >= "2026-08-28" && row.day <= "2026-09-30");
      expect(got(days)).toEqual(sums(since, (row) => row.day));
    });

    it("without a start there is nothing before: it already looks at everything", async () => {
      const question = {
        measures: ["venta"],
        by: cut("month"),
        filters: [{ field: "fecha", op: "lte", value: "2026-09-30" }],
      };
      const answer = await ask({ ...question, before: { amount: 1 } });
      expect(answer).toEqual(await ask(question));
      expect(answer).not.toHaveProperty("before");
    });

    it("who is in a set is said by the days asked for, and its past comes with it", async () => {
      const rows = moved();
      const stores = storesOf(rows.filter(inSeptember));
      expect(stores.has(closed())).toBe(false);
      const answer = await ask(
        {
          measures: ["venta"],
          sets: ["comparables"],
          by: cut("month"),
          filters: [september],
          before: { amount: 1 },
        },
        { model: withSets(), setup: moving() },
      );
      const inside = rows.filter((row) => stores.has(row.tienda ?? ""));
      const upTo = inside.filter((row) => row.day >= "2026-08-01" && row.day <= "2026-09-30");
      expect(got(answer)).toEqual(sums(upTo, (row) => `${row.day.slice(0, 7)}-01`));
    });

    it("a total that is not cut by the date has no periods to bring", async () => {
      const question = { measures: ["venta"], filters: [september] };
      expect(await ask({ ...question, before: { amount: 1 } })).toEqual(await ask(question));
    });

    it("it does not go together with comparing", async () => {
      const question = { measures: ["venta"], filters: [september], before: { amount: 1 } };
      await expect(ask({ ...question, by: cut("month"), compare: oneMonth })).rejects.toMatchObject(
        { details: { reason: "before_and_compare" } },
      );
    });
  });

  describe("a short period", () => {
    const day = "2026-09-18";
    const holiday = between(day, day);
    /** That day only two stores opened, and all of them the rest of the week. */
    const few = () => named().slice(2, 4);
    const setup = () =>
      without(`fecha_negocio = '${day}' and tienda_id not in (${few().map(numberOf).join(", ")})`);
    const rows = () => lines().filter((row) => row.day !== day || few().includes(row.tienda ?? ""));

    it("looks back the days the set says, in each of the two", async () => {
      const the = withSets({}, () => {}, 7);
      const question = { measures: ["venta_comparable"], compare: weekBefore, filters: [holiday] };
      const answer = await ask(question, { model: the, setup: setup() });
      const week = (last: string) => (row: Line) => row.day > plus(last, -7) && row.day <= last;
      const before = plus(day, -7);
      const stores = both(rows().filter(week(day)), rows().filter(week(before)));
      const inside = rows().filter((row) => stores.has(row.tienda ?? ""));
      expect(stores.size).toBeGreaterThan(2);
      const [row = []] = answer.rows;
      expect(cents(row[0])).toBe(net(inside.filter((one) => one.day === day)));
      expect(cents(row[1])).toBe(net(inside.filter((one) => one.day === before)));
      expect(answer.sets).toEqual([
        {
          name: "comparables",
          values: stores.size,
          widened: {
            current: { from: plus(day, -6), to: day },
            compared: { from: plus(before, -6), to: before },
          },
        },
      ]);
    });

    it("if the set does not say it, only the day itself", async () => {
      const question = { measures: ["venta_comparable"], compare: weekBefore, filters: [holiday] };
      const answer = await ask(question, { model: withSets(), setup: setup() });
      const stores = both(
        rows().filter((row) => row.day === day),
        rows().filter((row) => row.day === plus(day, -7)),
      );
      expect(answer.sets).toEqual([{ name: "comparables", values: stores.size }]);
      expect(stores.size).toBeLessThanOrEqual(2);
    });
  });

  it("with a calendar of loose days, it looks only at the days that are compared", async () => {
    // The 5th is compared with August 20, and the 6th with the 3rd: what is in between is not looked at.
    const alignment = new Map([
      ["2026-09-05", "2026-08-20"],
      ["2026-09-06", "2026-08-03"],
    ]);
    const pairs = [...alignment.values()];
    const gone = `tienda_id = ${numberOf(opened())} and fecha_negocio in ('${pairs.join("', '")}')`;
    const answer = await ask(
      {
        measures: ["venta_comparable"],
        compare: { kind: "rule", name: "evento" },
        filters: [between("2026-09-05", "2026-09-06")],
      },
      {
        model: withSets(),
        setup: without(gone),
        rule: async () => ({
          kind: "calendar",
          alignment: {
            pairs: alignment,
            range: { from: "2026-08-03", to: "2026-08-20" },
            contiguous: false,
          },
        }),
      },
    );
    const rows = lines().filter((row) => !(row.tienda === opened() && pairs.includes(row.day)));
    const stores = both(
      rows.filter((row) => alignment.has(row.day)),
      rows.filter((row) => pairs.includes(row.day)),
    );
    expect(stores.has(opened())).toBe(false);
    expect(answer.sets).toEqual([{ name: "comparables", values: stores.size }]);
  });

  it("without anyone in it there is no row, and not all of them", async () => {
    // Nobody sold in August.
    const answer = await ask(
      {
        measures: ["venta_comparable", "venta"],
        by: [{ dimension: "tienda" }],
        compare: oneMonth,
        filters: [september],
      },
      { model: withSets(), setup: without("fecha_negocio < '2026-09-01'") },
    );
    expect(answer.sets).toEqual([{ name: "comparables", values: 0 }]);
    expect(answer.rows.length).toBeGreaterThan(5);
    expect(answer.rows.every((row) => Number(row[1] ?? 0) === 0)).toBe(true);
    expect(answer.rows.some((row) => Number(row[5]) > 0)).toBe(true);
  });

  it("each person gets the set of what they see", async () => {
    const region = must(regions()[0]);
    const rows = moved().filter((row) => row.region === region);
    const stores = both(rows.filter(inSeptember), rows.filter(august));
    const answer = await ask(
      { measures: ["venta_comparable"], compare: oneMonth, filters: [september] },
      {
        model: withSets(),
        setup: { ...moving(), ...BY_REGION },
        subject: holding([region]),
      },
    );
    const now = rows.filter(inSeptember).filter((row) => stores.has(row.tienda ?? ""));
    expect(cents(answer.rows[0]?.[0])).toBe(net(now));
    expect(answer.sets).toEqual([{ name: "comparables", values: stores.size }]);
    expect(answer.notices).toContainEqual({ code: "restricted", measure: "venta_comparable" });
  });

  it("whoever does not see what the set is made of does not get its figures", async () => {
    const setup: Setup = {
      policies: {
        tiendas: { rows: [], columns: [{ column: "nombre", class: "sensitive" }] },
      },
    };
    const answer = await ask(
      { measures: ["venta_comparable", "venta"], compare: oneMonth, filters: [september] },
      {
        model: withSets(),
        setup,
        subject: { grants: new Map(), seesSensitive: false },
      },
    );
    expect(answer.rows[0]?.[0]).toBeNull();
    expect(answer.rows[0]?.[4]).not.toBeNull();
    expect(answer.notices).toContainEqual({ code: "restricted", measure: "venta_comparable" });
    expect(answer.sets).toEqual([{ name: "comparables", values: null }]);
  });

  it("a table that does not reach its dimension says so, and the rest comes out", async () => {
    const answer = await ask(
      { measures: ["presupuesto", "venta"], sets: ["comparables"], filters: [september] },
      { model: withSets() },
    );
    expect(answer.notices).toContainEqual({
      code: "measure_not_available",
      measure: "presupuesto",
      reason: "grain_not_available",
      name: "tienda",
    });
    expect(answer.rows[0]?.[1]).not.toBeNull();
  });

  it("one whose measure can no longer be calculated leaves only its figures empty", async () => {
    const the = withSets({}, (m) => {
      m.sets = { comparables: { dimension: "tienda", has: "rota" } };
      m.measures.rota = {
        table: "lineas",
        value: { kind: "aggregate", agg: "sum", column: "se_fue" },
      };
    });
    const answer = await ask(
      { measures: ["venta_comparable", "venta"], filters: [september] },
      { model: the },
    );
    expect(answer.rows[0]?.[0]).toBeNull();
    expect(answer.rows[0]?.[1]).not.toBeNull();
    expect(answer.notices).toContainEqual({
      code: "measure_not_available",
      measure: "venta_comparable",
      reason: "set_not_available",
      name: "comparables",
    });
  });

  it("one with more values than can be looked for says so", async () => {
    const columns = columnsOf("venta_lineas").map(({ name }) =>
      name === "canal_id" ? "g as canal_id" : `l.${name}`,
    );
    const many = `select ${columns.join(", ")} from generate_series(1, 10001) g
      cross join (select * from ref.venta_lineas where fecha_negocio = '2026-09-02' limit 1) l`;
    const the = withSets({}, (m) => {
      m.sets = { comparables: { dimension: "canal", has: "lineas" } };
    });
    expect(
      await reasonOf(
        ask(
          { measures: ["venta_comparable"], filters: [september] },
          { model: the, setup: { queries: { venta_lineas: many } } },
        ),
      ),
    ).toBe("set_too_large");
  });
});

describe("tablas grandes", () => {
  const range = (from: string, to: string) => ({
    field: "fecha",
    op: "between",
    value: [from, to],
  });
  const week = range("2026-09-07", "2026-09-13");

  /** A statement with its values written. From the last placeholder to the first: `$1` also starts `$10`. */
  const withValues = ({ query }: ModelStatement): string =>
    query.params.reduceRight(
      (sql, { value }, i) => sql.replaceAll(`$${i + 1}`, `'${String(value)}'`),
      query.sql,
    );

  /** The plan of a statement, with reading the whole table as a last resort. */
  async function planOf(statement: ModelStatement): Promise<string> {
    const client = await t.db.$client.connect();
    try {
      await client.query("set enable_seqscan = off");
      const { rows } = await client.query(`explain (costs off) ${withValues(statement)}`);
      return rows.map((row) => String(Object.values(row)[0])).join("\n");
    } finally {
      await client.query("reset enable_seqscan");
      client.release();
    }
  }

  /**
   * Whether the source finds the rows through the index of that column, without reading the rest of
   * the table.
   */
  const searches = (plan: string, column: string) =>
    plan.split("\n").some((line) => line.includes("Index Cond") && line.includes(column));

  let setup: Setup;
  beforeAll(async () => {
    setup = {
      queries: {
        venta_lineas: await copyOf("venta_lineas", "lineas_indice", "true"),
        inventario: await copyOf("inventario", "inventario_indice", "true"),
        ventas: await copyOf("ventas", "ventas_indice", "true"),
      },
    };
    await write("create index on ref.lineas_indice (fecha_negocio)");
    await write("create index on ref.inventario_indice (fecha)");
    await write("create index on ref.ventas_indice (vendido_en)");
    for (const name of ["lineas", "inventario", "ventas"])
      await write(`analyze ref.${name}_indice`);
  });

  const formulas = {
    neta: "SUM([lineas].[importe_neto] / [lineas].[unidades])",
    acumulada: "RUNNING([venta])",
  };

  it("una pregunta con sus días lee por el índice de la fecha, y nada más que eso", async () => {
    const the = withFormulas(formulas);
    const asks: { question: Record<string, unknown>; options: Ask }[] = [];
    for (const level of ["day", "week", "month", "year", "periodo_comercial"]) {
      for (const measure of ["venta", "neta", "acumulada", "promedio"]) {
        const by = [{ dimension: "fecha", level }];
        asks.push({ question: { measures: [measure], by, filters: [week] }, options: {} });
      }
    }
    // With a row permission, with the range in two filters, and asking for another currency.
    const by = [{ dimension: "marca" }];
    const sides = [
      { field: "fecha", op: "gt", value: "2026-09-06" },
      { field: "fecha", op: "lt", value: "2026-09-14" },
    ];
    asks.push(
      {
        question: { measures: ["neta"], by, filters: [week] },
        options: { setup: BY_REGION, subject: holding([must(regions()[0])]) },
      },
      { question: { measures: ["venta"], by, filters: sides }, options: {} },
      { question: { measures: ["venta"], by, filters: [week], currency: "XQB" }, options: {} },
    );
    for (const { question, options } of asks) {
      const what = JSON.stringify(question);
      const own = { ...options.setup, ...setup };
      const answer = await ask(question, { ...options, model: the, setup: own });
      const read = statements.filter(({ query }) => query.sql.includes("lineas_indice"));
      expect(read.length, what).toBeGreaterThan(0);
      for (const one of read) {
        expect(one.query.sql, what).not.toContain("MIN(");
        expect(searches(await planOf(one), "fecha_negocio"), one.query.sql).toBe(true);
        // The two days go once each: repeated, the source expects fewer rows than there are.
        const days = one.query.params.filter(({ value }) => String(value).startsWith("2026-09"));
        expect(days, what).toHaveLength(2);
      }
      expect(answer.rows, what).toEqual((await ask(question, { ...options, model: the })).rows);
      expect(answer.rows.length, what).toBeGreaterThan(0);
    }
  });

  it("al comparar, los dos períodos leen por el índice", async () => {
    const question = {
      measures: ["venta"],
      by: [{ dimension: "fecha", level: "day" }],
      filters: [week],
      compare: { kind: "previous_period" },
    };
    const answer = await ask(question, { setup });
    expect(statements).toHaveLength(2);
    for (const one of statements) {
      expect(searches(await planOf(one), "fecha_negocio"), one.query.sql).toBe(true);
    }
    expect(answer.rows).toEqual((await ask(question)).rows);
  });

  it("una foto se busca por su fecha, al elegirla y al sumarla", async () => {
    for (const measures of [
      ["existencias"],
      ["iniciales"],
      ["existencias_medias"],
      ["variantes"],
    ]) {
      const question = { measures, by: [{ dimension: "fecha", level: "month" }], filters: [week] };
      const answer = await ask(question, { setup });
      expect(statements.length).toBeGreaterThan(1);
      for (const one of statements) {
        expect(searches(await planOf(one), "fecha"), one.query.sql).toBe(true);
      }
      expect(answer).toEqual(await ask(question));
    }
    // Without days in the question, those chosen are looked for one by one all the same.
    const last = { measures: ["existencias"], by: [{ dimension: "tienda" }] };
    const latest = await ask(last, { setup });
    const summed = must(statements.find(({ query }) => query.sql.includes("SUM(")));
    expect(searches(await planOf(summed), "fecha"), summed.query.sql).toBe(true);
    expect(latest).toEqual(await ask(last));
  });

  it("filtrar una foto por otra de sus fechas no esconde una llave repetida", async () => {
    const twice: Setup = {
      queries: {
        inventario: `select * from ref.inventario_indice union all
          select fecha, tienda_id, variante_id, existencias, timestamptz '2020-01-01T00:00:00Z'
          from ref.inventario_indice -- dos veces`,
      },
    };
    const the = model(A, (m) => {
      m.dimensions.cargado = { table: "inventario", column: "cargado_en", date: "instant" };
    });
    const loaded = { field: "cargado", op: "gte", value: "2021-01-01" };
    const question = { measures: ["existencias"], filters: [week, loaded] };
    expect(await reasonOf(ask(question, { model: the, setup: twice }))).toBe(
      "relation_key_not_unique",
    );
    expect(await reasonOf(ask(question, { model: the }))).toBe("no falló");
  });

  it("el día de una foto tomada en un momento es el de la zona del modelo", async () => {
    // 20:00 UTC of the 1st is the early hours of the 2nd in that zone.
    const moments: Setup = {
      queries: {
        pedidos_exterior: `select 'p' as pedido_id, 'x' as sucursal_codigo, m as vendido_en,
          cast(m as date) as fecha_local, 0 as hora_local, 'XQB' as moneda,
          cast(null as text) as producto_codigo, u as unidades, numeric '100' as importe, m as cargado_en
          from (values (timestamptz '2026-08-01T10:00:00Z', 1), (timestamptz '2026-08-01T20:00:00Z', 2),
            (timestamptz '2026-08-02T20:00:00Z', 4)) as v(m, u) -- tres`,
      },
    };
    const the = model(B, (m) => {
      m.tables.pedidos = {
        kind: "snapshot",
        datasetId: idOf("pedidos_exterior"),
        key: ["pedido_id"],
        date: { column: "vendido_en", kind: "instant", grain: "day" },
        gaps: "none",
      };
      must(m.measures.pedidos).overTime = "last";
      m.measures.cuantas = {
        table: "pedidos",
        value: { kind: "aggregate", agg: "sum", column: "unidades" },
        overTime: "last",
      };
    });
    for (const [day, units] of [
      ["2026-08-01", 1],
      ["2026-08-02", 2],
      ["2026-08-03", 4],
    ] as const) {
      const question = { measures: ["cuantas"], filters: [range(day, day)] };
      const answer = await ask(question, { model: the, setup: moments });
      expect(Number(answer.rows[0]?.[0]), day).toBe(units);
    }
  });

  it("los valores del dataset, los de la fecha y los demás van cada uno en su lugar", async () => {
    const own: Setup = {
      queries: {
        venta_lineas: "select * from ref.lineas_indice where linea >= {{minimo}}",
        inventario: "select * from ref.inventario_indice where variante_id >= {{minimo}}",
        tiendas: "select * from ref.tiendas where tienda_id >= {{minimo}}",
      },
    };
    const region = { field: "region", op: "eq", value: must(regions()[0]) };
    const by = [{ dimension: "tienda" }];
    for (const measures of [["venta"], ["existencias"]]) {
      const question = { measures, by, filters: [region, week] };
      const answer = await ask(question, { setup: own });
      expect(answer.rows.length).toBeGreaterThan(0);
      expect(answer.rows).toEqual((await ask(question)).rows);
    }
  });

  it("los días de una fecha no son los de otra que se llama igual", async () => {
    const the = model(A, (m) => {
      m.dimensions.dia_boleta = { table: "ventas", column: "fecha_negocio", date: "local" };
    });
    // The receipt, forty days after its lines.
    const columns = Object.keys(must(data.records("ventas")[0]))
      .map((name) => (name === "fecha_negocio" ? `${name} + 40 as ${name}` : name))
      .join(", ");
    const later: Setup = { queries: { ventas: `select ${columns} from ref.ventas -- después` } };
    const answer = await ask(
      {
        measures: ["lineas"],
        by: [{ dimension: "fecha", level: "month" }],
        filters: [{ field: "dia_boleta", op: "between", value: ["2026-10-11", "2026-10-20"] }],
      },
      { model: the, setup: later },
    );
    const count = lines().filter(({ day }) => day >= "2026-09-01" && day <= "2026-09-10").length;
    expect(answer.rows).toEqual([["2026-09-01", count]]);
  });

  it("sin días en la pregunta, el primero y el último salen del índice", async () => {
    const question = { measures: ["venta"], by: [{ dimension: "fecha", level: "month" }] };
    const answer = await ask(question, { setup });
    expect(statements).toHaveLength(2);
    expect(await planOf(must(statements[0]))).toMatch(/Limit[\s\S]*Index[\s\S]*Limit[\s\S]*Index/);
    expect(answer.rows).toEqual((await ask(question)).rows);
    // Of a moment one has to be read to know whether it brings a zone: also through the index.
    const moment = {
      measures: ["boletas_total"],
      relations: ["momento"],
      by: [{ dimension: "fecha", level: "month" }],
      filters: [week],
    };
    const instants = await ask(moment, { setup });
    expect(statements).toHaveLength(2);
    expect(await planOf(must(statements[0]))).toMatch(/Limit[\s\S]*Index[\s\S]*Limit[\s\S]*Index/);
    expect(searches(await planOf(must(statements[1])), "vendido_en")).toBe(true);
    expect(instants.rows).toEqual((await ask(moment)).rows);
  });

  // One range per test: each is thirty questions to the database.
  it.each([
    ["9999-12-01", "9999-12-31"],
    ["9998-01-01", "9998-01-31"],
    ["9997-12-01", "9997-12-31"],
    ["0001-01-01", "0001-01-31"],
    ["0002-01-01", "0002-01-31"],
  ] as const)(
    "pedir días en los bordes del calendario contesta vacío, y no falla: de %s a %s",
    async (from, to) => {
      const levels: [string, string[]][] = [
        ["lineas", ["day", "week", "month", "quarter", "year", "periodo_comercial"]],
        ["existencias", ["day", "week", "month", "quarter", "year"]],
        ["presupuesto", ["month", "quarter", "year"]],
      ];
      for (const config of [A, B]) {
        for (const [measure, cuts] of levels) {
          for (const level of cuts) {
            const by = [{ dimension: "fecha", level }];
            const question = { measures: [measure], by, filters: [range(from, to)] };
            const answer = await ask(question, { model: model(config) });
            expect(answer.rows, JSON.stringify(question)).toEqual([]);
          }
        }
        // A rate is looked for up to several days before the one asked for.
        const converted = { measures: ["venta"], currency: "XQB", filters: [range(from, to)] };
        expect((await ask(converted, { model: model(config) })).rows).toEqual([[null]]);
      }
    },
  );

  it("un rango de siglos no se escribe entero: se mira antes qué días tienen filas", async () => {
    const all = { measures: ["venta"], by: [{ dimension: "fecha", level: "month" }] };
    const question = { ...all, filters: [range("0001-01-01", "9999-12-31")] };
    const answer = await ask(question, { setup });
    expect(statements).toHaveLength(2);
    expect(answer.rows).toEqual((await ask(all)).rows);
  });

  it("cada fórmula por fila se calcula una vez, la usen cuántos la usen", async () => {
    // A division that counts how many times it was done. It says it always gives the same, so the
    // source treats it like any calculation and copies it wherever suits it.
    await write("create sequence ref.cuentas");
    await write(`create function ref.contada(a float8, b float8) returns float8 immutable language plpgsql
      as $$ begin perform nextval('ref.cuentas'); return a / nullif(b, 0); end $$`);
    const { dialect } = POSTGRES_MANIFEST;
    const counting: SqlDialect = {
      ...dialect,
      formulas: {
        ...dialect.formulas,
        divide: "ref.contada(CAST({0} AS float8), CAST({1} AS float8))",
      },
    };
    const the = withFormulas({
      neta: "SUM([lineas].[importe_neto] / [lineas].[unidades])",
      mayor_neta: "MAX(ROUND([lineas].[importe_neto] / [lineas].[unidades], 2))",
    });
    const { n } = must(
      (
        await write(`select count(*)::int as n from ref.lineas_indice
          where fecha_negocio between '2026-09-07' and '2026-09-13'`)
      )[0],
    );
    expect(n).toBeGreaterThan(20);
    for (const measure of ["neta", "mayor_neta"]) {
      const question = { measures: [measure], by: [{ dimension: "marca" }], filters: [week] };
      // The connector account cannot write to the sequence: the statement runs apart.
      await ask(question, { model: the, setup: { ...setup, dialect: counting } }).catch(() => null);
      await write("alter sequence ref.cuentas restart");
      await write(withValues(must(statements[0])));
      const [{ last_value: times }] = await write("select last_value from ref.cuentas");
      expect(Number(times), measure).toBe(n);
    }
  });

  it("una fecha sin fin, o de antes de los años que se escriben, no cuenta en ningún rango", async () => {
    const columns = Object.keys(must(data.records("venta_lineas")[0]))
      .map((name) => (name === "fecha_negocio" ? "v.d as fecha_negocio" : `l.${name}`))
      .join(", ");
    const odd: Setup = {
      queries: {
        venta_lineas: `select * from ref.lineas_indice union all
          select ${columns} from (select * from ref.lineas_indice limit 1) as l
          cross join (values (date 'infinity'), (date '-infinity'), (date '0044-03-15 BC'),
            (date '12026-01-05'), (cast(null as date))) as v(d) -- raras`,
      },
    };
    for (const level of [null, "day", "month"]) {
      const by = level === null ? [] : [{ dimension: "fecha", level }];
      for (const [op, value] of [
        ["gte", "2026-09-01"],
        ["gt", "2026-09-01"],
        ["lte", "2026-09-01"],
        ["lt", "2026-09-01"],
        ["ne", "2026-09-01"],
        ["not_null", undefined],
      ]) {
        const filter = { field: "fecha", op, ...(value === undefined ? {} : { value }) };
        const question = { measures: ["lineas"], by, filters: [filter] };
        const answer = await ask(question, { setup: odd });
        expect(answer.rows, JSON.stringify(question)).toEqual((await ask(question)).rows);
      }
      const empty = { field: "fecha", op: "is_null" };
      const without = await ask({ measures: ["lineas"], by, filters: [empty] }, { setup: odd });
      expect(without.rows).toEqual([level === null ? [5] : [null, 5]]);
      // Without a filter the five go to the group without date.
      const count = (rows: DataModelAnswer["rows"]) => total(rows, (row) => Number(row.at(-1)));
      const whole = await ask({ measures: ["lineas"], by }, { setup: odd });
      const usual = await ask({ measures: ["lineas"], by });
      expect(count(whole.rows)).toBe(count(usual.rows) + 5);
      expect(whole.rows).toHaveLength(usual.rows.length + (by.length === 0 ? 0 : 1));
    }
  });
});

describe("how many times the source is read (ADR 0437)", () => {
  const byRegion = { by: [{ dimension: "region" }] };

  it("reads once the amounts and the counts of the same rows", async () => {
    const together = await ask({ measures: ["venta", "unidades", "boletas"], ...byRegion });
    expect(statements).toHaveLength(1);
    for (const [at, name] of ["venta", "unidades", "boletas"].entries()) {
      const alone = await ask({ measures: [name], ...byRegion });
      expect(together.rows.map((row) => [row[0], row[at + 1]])).toEqual(alone.rows);
      // Its currency is still that of each one, and a count has none.
      expect(together.columns[at + 1]).toEqual(alone.columns[1]);
    }
  });

  it("converted, an amount is still read apart from what is not converted", async () => {
    const asked = { measures: ["venta", "unidades"], ...byRegion, currency: "XCC" };
    const together = await ask(asked);
    for (const [at, measures] of [["venta"], ["unidades"]].entries()) {
      const alone = await ask({ ...asked, measures });
      expect(together.rows.map((row) => [row[0], row[at + 1]])).toEqual(alone.rows);
    }
  });

  it("asks at once for what does not depend on each other", async () => {
    const question = {
      measures: ["venta", "presupuesto"],
      by: [{ dimension: "marca" }],
      filters: [{ field: "fecha", op: "between", value: ["2026-09-01", "2026-09-30"] }],
      compare: { kind: "previous_period" },
    };
    // Two tables, each in two periods. One after the other, the first would wait for ever.
    const answer = await ask(question, { asked: untilTogether(4) });
    expect(statements).toHaveLength(4);
    expect(answer.rows).toEqual((await ask(question)).rows);
  });
});

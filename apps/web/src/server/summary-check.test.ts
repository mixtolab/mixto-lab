/**
 * The check of a summary against its detail (ADR 0307), with real copies in the real store. Each case
 * is a summary, well or badly declared, over the same facts (made up). It is looked at twice: what the
 * check says of it, and what the engine of the models answers with it and without it. They have to
 * agree: if the check lets it through, no question gives another figure; if it does not, some does.
 */
import { randomBytes } from "node:crypto";
import type { CommonType, CommonValue, Row } from "@mixto/connectors";
import {
  createLogger,
  type DatasetColumn,
  type DatasetSummaryColumn,
  type DatasetSummaryCut,
  uuidv7,
} from "@mixto/core";
import {
  type DataModel,
  type DataModelAnswer,
  serializeDataModel,
  validateDataModel,
} from "@mixto/core/data-model";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  createPostgresMaterializationStore,
  type PostgresMaterializationStore,
  type StoredColumn,
} from "@mixto/platform";
import { executeQuery } from "@mixto/query";
import {
  answerModelQuestion,
  checkSummary,
  type ModelDataset,
  type ModelPlace,
  type SummaryVerdict,
} from "@mixto/query/model";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { savedPlaceOf } from "./saved-copy";

const DETAIL = "00000000-0000-4000-8000-000000000001";
const SUMMARY = "00000000-0000-4000-8000-000000000002";
const MODEL = "11111111-1111-4111-8111-111111111111";
const LIMITS = {
  maxRows: 50_000,
  timeoutMs: 20_000,
  maxResultBytes: 64 * 1024 * 1024,
  maxBytesRead: 10 ** 10,
};

let t: TestDatabase;
let store: PostgresMaterializationStore;
let place: ReturnType<typeof savedPlaceOf>;
let role: string;
let tables = 0;

beforeAll(async () => {
  t = await createTestDatabase();
  store = createPostgresMaterializationStore({
    pool: t.db.$client,
    databaseUrl: t.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 3,
    logger: createLogger({ sink: () => {} }),
  });
  place = savedPlaceOf(uuidv7());
  role = (await store.placeOf(place)).role;
});

afterAll(async () => {
  await store?.close();
  await t?.db.execute(sql.raw(`drop owned by "${role}"`));
  await t?.db.execute(sql.raw(`drop role if exists "${role}"`));
  await t?.drop();
});

// ── The facts ─────────────────────────────────────────────────────────────────────────

type Named = Pick<DatasetColumn, "name" | "type">;
const COLUMNS: readonly Named[] = [
  { name: "id", type: "integer" },
  { name: "dia", type: "date" },
  { name: "momento", type: "datetime" },
  { name: "reloj", type: "datetime" },
  { name: "tienda", type: "text" },
  { name: "importe", type: "decimal" },
  { name: "peso", type: "float" },
];

/** Store, date and amount missing here and there, and a store without any amount. */
const STORES = ["norte", "sur", null, "sin importe"];
const AMOUNTS = ["10.50", "0.1", "-3.333", "1000000000000.01", null, "7"];

/** One fact every five hours for a year and a half: it crosses every change of hour and of year. */
function facts(from = "2025-01-01T00:30:00Z", count = 2600): Row[] {
  const start = Date.parse(from);
  return Array.from({ length: count }, (_, i) => {
    const moment = new Date(start + i * 5 * 3_600_000).toISOString().replace(".000Z", "Z");
    const store = STORES[(i * 7) % STORES.length] ?? null;
    return [
      i,
      i % 97 === 0 ? null : moment.slice(0, 10),
      moment,
      moment.slice(0, 19),
      store,
      store === "sin importe" ? null : (AMOUNTS[i % AMOUNTS.length] ?? null),
      0.1 * (i % 13),
    ] as Row;
  });
}
const FACTS = facts();

// ── A case ────────────────────────────────────────────────────────────────────────────

interface Case {
  /** What is summarized. Without it, `FACTS`. */
  readonly rows?: readonly Row[];
  /** The query of the summary, over `hechos`. */
  readonly query: string;
  readonly rules: readonly DatasetSummaryColumn[];
  /** The calendar and the zone of the model that asks. */
  readonly zone?: string;
  readonly weekStart?: number;
  readonly yearStartMonth?: number;
  /** By which periods it is asked, and over which date. */
  readonly levels?: readonly string[];
  readonly date?: "momento" | "reloj";
}

const group = (
  column: string,
  source = column,
  cut: DatasetSummaryCut | null = null,
): DatasetSummaryColumn => ({ kind: "group", column, source, cut });

const COUNTS: readonly DatasetSummaryColumn[] = [
  { kind: "count", column: "n", source: null },
  { kind: "sum", column: "total", source: "importe" },
  { kind: "count", column: "con", source: "importe" },
  { kind: "min", column: "menor", source: "importe" },
  { kind: "max", column: "mayor", source: "importe" },
];
const COUNTS_SQL =
  "count(*) as n, sum(importe) as total, count(importe) as con, min(importe) as menor, max(importe) as mayor";

function modelOf(one: Case): DataModel {
  const over = (agg: "sum" | "count" | "avg" | "min" | "max", column: string) => ({
    table: "hechos",
    value: { kind: "aggregate" as const, agg, column },
  });
  const read = validateDataModel(
    serializeDataModel({
      tables: {
        hechos: {
          kind: "rows",
          datasetId: DETAIL,
          key: ["id"],
          date: { column: "dia", kind: "local", grain: "day" },
          otherDates: {
            momento: { column: "momento", kind: "instant", grain: "day" },
            reloj: { column: "reloj", kind: "local", grain: "day" },
          },
        },
      },
      relations: {},
      dimensions: { tienda: { table: "hechos", column: "tienda" } },
      hierarchies: {},
      measures: {
        filas: { table: "hechos", value: { kind: "aggregate", agg: "count_rows" } },
        total: over("sum", "importe"),
        con: over("count", "importe"),
        promedio: over("avg", "importe"),
        menor: over("min", "importe"),
        mayor: over("max", "importe"),
        peso: over("sum", "peso"),
      },
      time: {
        dimension: "fecha",
        zone: one.zone ?? "UTC",
        weekStart: one.weekStart ?? 1,
        yearStartMonth: one.yearStartMonth ?? 1,
      },
      openTables: [],
    } as DataModel),
  );
  if (!read.ok) throw new Error(JSON.stringify(read.problems));
  return read.model;
}

const describedAs = (name: string, type: CommonType): DatasetColumn => ({
  name,
  type,
  label: null,
  format: null,
  decimals: null,
  currency: null,
  unit: null,
  role: "dimension",
});

/** Runs a text over the copies, as the app reads them. */
async function read(text: string) {
  const session = await store.openSession(place);
  try {
    return await executeQuery({
      session,
      capabilities: store.capabilities,
      query: { sql: text, params: [] },
      limits: LIMITS,
      access: null,
    });
  } finally {
    await session.close();
  }
}

interface Looked {
  readonly verdict: SummaryVerdict;
  /** The questions made, those the summary answered, and those in which it gave something else. */
  readonly asked: number;
  readonly answered: number;
  readonly wrong: readonly string[];
}

/** Saves both copies as a refresh does, asks the check, and then the engine with it and without it. */
async function look(one: Case): Promise<Looked> {
  tables += 1;
  const detail = `c_detalle_${tables}`;
  const summary = `c_resumen_${tables}`;
  const saved = await store.replaceTable({
    ...place,
    table: detail,
    columns: COLUMNS,
    rows: [one.rows ?? FACTS],
  });
  const made = await read(`with hechos as (select * from ${detail}) (${one.query})`);
  const columns = made.columns.map(({ name, type }) => describedAs(name, type));
  const published = COLUMNS.map(({ name, type }) => describedAs(name, type));
  const summaryOf = { datasetId: DETAIL, columns: [...one.rules] };
  let verdict: SummaryVerdict | undefined;
  await store.replaceTable({
    ...place,
    table: summary,
    columns: made.columns,
    rows: [made.rows],
    check: {
      timeoutMs: 20_000,
      run: async (loaded) => {
        const asSaved = (list: readonly StoredColumn[]) =>
          list.map(({ name, type }) => ({ name, type }));
        verdict = await checkSummary({
          dialect: store.dialect,
          summaryOf,
          summary: { from: loaded.from, columns: asSaved(loaded.columns), published: columns },
          detail: { from: `"${detail}"`, columns: asSaved(saved.columns), published },
          read: loaded.read,
        });
      },
    },
  });
  if (verdict === undefined) throw new Error("no se comparó");

  const at = (table: string): ModelPlace => ({
    location: "copias",
    saved: true,
    dialect: store.dialect,
    compile: () => ({ sql: `select * from "${table}"`, params: [] }),
  });
  const open = { rows: [], columns: [] };
  const model = modelOf(one);
  let used = false;
  const ask = (question: Record<string, unknown>, withSummary: boolean): Promise<DataModelAnswer> =>
    answerModelQuestion({
      model,
      question: { model: MODEL, ...question },
      datasets: new Map<string, ModelDataset>([
        [
          DETAIL,
          {
            definition: { columns: published, parameters: [] },
            policy: open,
            places: [at(detail)],
            summaries: withSummary
              ? [
                  {
                    datasetId: SUMMARY,
                    summaryOf,
                    columns,
                    policy: open,
                    rows: 0,
                    place: at(summary),
                  },
                ]
              : [],
          },
        ],
      ]),
      subject: { grants: new Map(), seesSensitive: true },
      workspace: { currency: "XAA", locale: "es", timezone: "UTC", weekStart: 1 },
      now: new Date("2026-10-01T00:00:00Z"),
      comparisonRule: async () => null,
      run: async (statement) => {
        used ||= statement.datasets.includes(SUMMARY);
        const session = await store.openSession(place);
        try {
          const result = await executeQuery({
            session,
            capabilities: store.capabilities,
            query: statement.query,
            limits: LIMITS,
            access: null,
            appliedAccess: statement.access,
          });
          return { rows: result.rows, truncated: result.truncated };
        } finally {
          await session.close();
        }
      },
    });
  const byStore = { dimension: "tienda" };
  const only = (value: string) => [{ field: "tienda", op: "eq", value }];
  const cuts: Record<string, unknown>[] = [
    { by: [] },
    { by: [byStore] },
    { by: [], filters: only("norte") },
    // No row: a count says zero and an amount says nothing.
    { by: [], filters: only("no existe") },
    { by: [byStore], filters: only("no existe") },
    ...(one.levels ?? []).flatMap((level) => [
      { by: [{ dimension: "fecha", level }] },
      { by: [{ dimension: "fecha", level }, byStore] },
    ]),
  ];
  let asked = 0;
  let answered = 0;
  const wrong: string[] = [];
  for (const cut of cuts) {
    for (const measures of [["filas", "total", "promedio"], ["con", "menor", "mayor"], ["peso"]]) {
      asked += 1;
      const question = {
        ...cut,
        measures,
        ...(one.date === undefined ? {} : { relations: [one.date] }),
      };
      used = false;
      const given = await ask(question, true);
      if (!used) continue;
      answered += 1;
      const right = await ask(question, false);
      if (written(given) !== written(right)) wrong.push(JSON.stringify(question));
    }
  }
  return { verdict, asked, answered, wrong };
}

const columnsIn = (verdict: SummaryVerdict) =>
  verdict.kind === "different" ? verdict.problems.map((one) => one.column) : [];

/**
 * An answer by its values: `1.50` and `1.500` are the same amount. An average that never ends is
 * written with as many digits as its amounts bring, so four decimals are looked at.
 */
const written = (answer: DataModelAnswer) =>
  JSON.stringify(answer, (_, value) =>
    typeof value === "string" && /^-?\d+\.\d+$/.test(value)
      ? value.replace(/(\.\d{4})\d+$/, "$1").replace(/\.?0+$/, "")
      : value,
  );

/** It lets it through, the engine used it, and nothing changed. */
async function passes(one: Case): Promise<void> {
  const { verdict, answered, wrong } = await look(one);
  expect(wrong).toEqual([]);
  expect(answered).toBeGreaterThan(0);
  expect(verdict).toEqual({ kind: "same" });
}

/** It stops it, saying in which columns, and the engine would have given another figure. */
async function stops(one: Case, columns: readonly string[]): Promise<void> {
  const { verdict, wrong } = await look(one);
  expect(columnsIn(verdict).sort()).toEqual([...columns].sort());
  expect(wrong.length).toBeGreaterThan(0);
}

const ZONE = "America/Santiago";
const LOCAL = `momento at time zone '${ZONE}'`;
/** The first day of a period of a year that starts in another month. */
const fiscal = (date: string, unit: "quarter" | "year", months: number) =>
  `(date_trunc('${unit}', ${date} - interval '${months} months') + interval '${months} months')::date`;

describe("un resumen bien declarado pasa", () => {
  it("por día y tienda, con días, tiendas e importes vacíos", async () => {
    await passes({
      query: `select dia, tienda, ${COUNTS_SQL} from hechos group by 1, 2`,
      rules: [group("dia"), group("tienda"), ...COUNTS],
      levels: ["day", "month"],
    });
  });

  it("aunque separe por algo que no declara, o reparta el grupo en varias filas", async () => {
    await passes({
      query: `select tienda, id % 3 as resto, ${COUNTS_SQL} from hechos group by 1, 2`,
      rules: [group("tienda"), ...COUNTS],
    });
  });

  it("con los decimales escritos de otra forma", async () => {
    await passes({
      query: `select tienda, count(*) as n, round(sum(importe), 9) as total, count(importe) as con,
        min(importe) as menor, max(importe)::numeric(40, 9) as mayor from hechos group by 1`,
      rules: [group("tienda"), ...COUNTS],
    });
  });

  it("sin agrupar por nada", async () => {
    await passes({ query: `select ${COUNTS_SQL} from hechos`, rules: COUNTS });
  });

  it("de un detalle sin filas, agrupe o no", async () => {
    await passes({ rows: [], query: `select ${COUNTS_SQL} from hechos`, rules: COUNTS });
    const { verdict, wrong } = await look({
      rows: [],
      query: `select dia, tienda, ${COUNTS_SQL} from hechos group by 1, 2`,
      rules: [group("dia"), group("tienda"), ...COUNTS],
      levels: ["month"],
    });
    expect(verdict).toEqual({ kind: "same" });
    expect(wrong).toEqual([]);
  });

  it.each([
    ["lunes", 1, 0],
    ["domingo", 7, 1],
    ["jueves", 4, 4],
  ])("por semanas que parten el %s", async (_, weekStart, shift) => {
    await passes({
      query: `select (date_trunc('week', dia + ${shift}) - interval '${shift} days')::date as semana, tienda, ${COUNTS_SQL} from hechos group by 1, 2`,
      rules: [
        group("semana", "dia", { grain: "week", weekStart, zone: null }),
        group("tienda"),
        ...COUNTS,
      ],
      weekStart,
      levels: ["week"],
    });
  });

  it.each([
    ["trimestres", "quarter", 2, 1],
    ["trimestres", "quarter", 6, 5],
    ["trimestres", "quarter", 11, 10],
    ["años", "year", 2, 1],
    ["años", "year", 6, 5],
    ["años", "year", 11, 10],
  ] as const)("por %s (%s) de un año que parte en el mes %i", async (_, grain, start, months) => {
    await passes({
      query: `select ${fiscal("dia", grain, months)} as periodo, tienda, ${COUNTS_SQL} from hechos group by 1, 2`,
      rules: [
        group("periodo", "dia", { grain, yearStartMonth: start, zone: null }),
        group("tienda"),
        ...COUNTS,
      ],
      yearStartMonth: start,
      levels: ["year"],
    });
  });

  it("una hora de reloj, por mes", async () => {
    await passes({
      query: `select date_trunc('month', reloj)::date as mes, ${COUNTS_SQL} from hechos group by 1`,
      rules: [group("mes", "reloj", { grain: "month", zone: null }), ...COUNTS],
      date: "reloj",
      levels: ["month"],
    });
  });

  it("un momento cortado en su zona, con sus cambios de hora", async () => {
    await passes({
      query: `select (${LOCAL})::date as dia_local, tienda, ${COUNTS_SQL} from hechos group by 1, 2`,
      rules: [
        group("dia_local", "momento", { grain: "day", zone: ZONE }),
        group("tienda"),
        ...COUNTS,
      ],
      zone: ZONE,
      date: "momento",
      levels: ["day", "month"],
    });
  });

  it("un momento cortado por trimestres fiscales de su zona", async () => {
    await passes({
      query: `select ${fiscal(LOCAL, "quarter", 1)} as trimestre, ${COUNTS_SQL} from hechos group by 1`,
      rules: [
        group("trimestre", "momento", { grain: "quarter", yearStartMonth: 2, zone: ZONE }),
        ...COUNTS,
      ],
      zone: ZONE,
      yearStartMonth: 2,
      date: "momento",
      levels: ["quarter"],
    });
  });

  it("un momento muy lejos de los demás no obliga a escribir todos los días de por medio", async () => {
    const far = (moment: string): Row => [-1, null, moment, null, "norte", "5", null];
    const rows = [...FACTS.slice(0, 300), far("1900-06-01T12:00:00Z"), far("9999-12-30T12:00:00Z")];
    const { verdict } = await look({
      rows,
      query: `select (${LOCAL})::date as dia_local, ${COUNTS_SQL} from hechos group by 1`,
      rules: [group("dia_local", "momento", { grain: "day", zone: ZONE }), ...COUNTS],
      zone: ZONE,
      date: "momento",
    });
    expect(verdict).toEqual({ kind: "same" });
  });
});

describe("uno mal declarado no pasa, y habría dado otra cifra", () => {
  const byStore = (counts: string, from = "hechos"): Case => ({
    query: `select tienda, ${counts} from ${from} group by 1`,
    rules: [group("tienda"), ...COUNTS],
  });

  it("otra agregación", async () => {
    await stops(byStore(COUNTS_SQL.replace("sum(importe)", "max(importe)")), ["total"]);
    await stops(byStore(COUNTS_SQL.replace("min(importe)", "max(importe)")), ["menor"]);
    await stops(byStore(COUNTS_SQL.replace("count(*)", "count(importe)")), ["n"]);
    await stops(byStore(COUNTS_SQL.replace("count(importe)", "count(*)")), ["con"]);
  });

  it("un cero donde el detalle no tiene dato, y al revés", async () => {
    await stops(byStore(COUNTS_SQL.replace("sum(importe)", "coalesce(sum(importe), 0)")), [
      "total",
    ]);
    await stops(
      byStore(
        COUNTS_SQL.replace("sum(importe)", "nullif(sum(importe), 0)"),
        "(select id, tienda, case when importe is null then null else 0 end as importe from hechos) x",
      ),
      ["total"],
    );
  });

  it("los decimales redondeados", async () => {
    await stops(byStore(COUNTS_SQL.replace("sum(importe)", "round(sum(importe), 2)")), ["total"]);
  });

  it("una parte de las filas: con grupos de menos, o con los mismos", async () => {
    await stops(byStore(COUNTS_SQL, "(select * from hechos where tienda is not null) x"), [
      "tienda",
    ]);
    // One row less out of 2,600, and it had no amount: only the row count says so.
    const last = FACTS.findLast((row) => row[4] === "sin importe")?.[0] as CommonValue;
    await stops(byStore(COUNTS_SQL, `(select * from hechos where id <> ${last}) x`), ["n"]);
  });

  it("las filas repetidas", async () => {
    await stops(byStore(COUNTS_SQL, "(select * from hechos union all select * from hechos) x"), [
      "n",
      "total",
      "con",
    ]);
  });

  it("un grupo con cero filas que el detalle no tiene, también si está vacío", async () => {
    const zero = `select 'cerrada' as tienda, 0 as n, null::numeric as total, 0 as con, null::numeric as menor, null::numeric as mayor`;
    for (const rows of [FACTS, []]) {
      await stops(
        {
          rows,
          query: `select tienda, ${COUNTS_SQL} from hechos group by 1 union all ${zero}`,
          rules: [group("tienda"), ...COUNTS],
        },
        ["tienda"],
      );
    }
  });

  it("otra semana", async () => {
    await stops(
      {
        query: `select date_trunc('week', dia)::date as semana, ${COUNTS_SQL} from hechos group by 1`,
        rules: [group("semana", "dia", { grain: "week", weekStart: 7, zone: null }), ...COUNTS],
        weekStart: 7,
        levels: ["week"],
      },
      ["semana"],
    );
  });

  it("otro año fiscal", async () => {
    await stops(
      {
        query: `select date_trunc('quarter', dia)::date as trimestre, ${COUNTS_SQL} from hechos group by 1`,
        rules: [
          group("trimestre", "dia", { grain: "quarter", yearStartMonth: 2, zone: null }),
          ...COUNTS,
        ],
        yearStartMonth: 2,
        levels: ["quarter"],
      },
      ["trimestre"],
    );
  });

  it.each([
    ["otra zona", "(momento at time zone 'UTC')"],
    ["la misma zona sin su cambio de hora", "(momento at time zone interval '-04:00')"],
  ])("%s", async (_, cut) => {
    const { verdict, wrong } = await look({
      query: `select ${cut}::date as dia_local, ${COUNTS_SQL} from hechos group by 1`,
      rules: [group("dia_local", "momento", { grain: "day", zone: ZONE }), ...COUNTS],
      zone: ZONE,
      date: "momento",
      levels: ["day"],
    });
    expect(verdict.kind).toBe("different");
    expect(wrong.length).toBeGreaterThan(0);
  });

  it("una medianoche que se repite: la base y el motor no le dan el mismo día", async () => {
    // In Saint John's, until 2011, the clock went back at 00:01: that day started twice. One of the
    // facts is from 23:30 of the second time round, 03:00 UTC.
    const zone = "America/St_Johns";
    const one: Case = {
      rows: facts("2010-11-06T07:00:00Z", 12),
      query: `select (momento at time zone '${zone}')::date as dia_local, ${COUNTS_SQL} from hechos group by 1`,
      rules: [group("dia_local", "momento", { grain: "day", zone }), ...COUNTS],
      zone,
      date: "momento",
      levels: ["day"],
    };
    const { verdict, wrong } = await look(one);
    expect(verdict.kind).toBe("different");
    expect(wrong.length).toBeGreaterThan(0);
  });
});

describe("lo que el motor no lee de un resumen no se compara", () => {
  it("la suma de una columna de coma flotante: sale siempre del detalle", async () => {
    const one: Case = {
      // Even badly made: no figure comes out of it.
      query: `select tienda, ${COUNTS_SQL}, max(peso) as peso, count(peso) as pesados from hechos group by 1`,
      rules: [
        group("tienda"),
        ...COUNTS,
        { kind: "sum", column: "peso", source: "peso" },
        { kind: "count", column: "pesados", source: "peso" },
      ],
    };
    const { verdict, asked, answered, wrong } = await look(one);
    expect(wrong).toEqual([]);
    // Two of the three questions of each cut: the third is that of the weight.
    expect(answered).toBe((asked / 3) * 2);
    expect(verdict).toEqual({ kind: "same" });
  });

  it("un resumen que nombra dos veces la misma columna no se usa, y se dice", async () => {
    const { verdict, answered } = await look({
      query: `select dia, date_trunc('month', dia)::date as mes, ${COUNTS_SQL} from hechos group by 1, 2`,
      rules: [group("dia"), group("mes", "dia", { grain: "month", zone: null }), ...COUNTS],
      levels: ["month"],
    });
    expect(answered).toBe(0);
    expect(verdict).toEqual({ kind: "unchecked", why: "not_used" });
  });
});

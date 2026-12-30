/**
 * The formulas of a question end to end against a real Postgres (ADR 0228): they are split into summaries,
 * the source groups them and the server does the final count. They are compared with SQL written here by
 * hand and, with random formulas, with the same count done row by row in the server. The latter also in
 * MySQL and MariaDB.
 *
 * The data is made up. It needs TEST_DATABASE_URL, and TEST_MYSQL_URL and TEST_MARIADB_URL for those two.
 */
import { createMariadbConnector, createMysqlConnector } from "@mixto/connector-mysql";
import {
  createTestDatabase as createMysqlDatabase,
  type TestDatabase as MysqlDatabase,
  testContext,
} from "@mixto/connector-mysql/testing";
import { POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import type {
  AnyConnector,
  CommonValue,
  ConnectorSession,
  QueryParam,
  SqlDialect,
} from "@mixto/connectors";
import type { FormulaDatetime } from "@mixto/connectors/formula";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { type AccessDecision, zoneClock } from "@mixto/core";
import {
  add,
  checkFormula,
  compileFinal,
  compileFormula,
  type Exact,
  exactOf,
  type FormulaCallNode,
  type FormulaColumnNode,
  type FormulaKind,
  type FormulaNode,
  type FormulaSettings,
  type FormulaType,
  type FormulaValue,
  isExact,
  parseFormula,
  planFormulas,
  printFormula,
  readValue,
  toFloat,
  writeValue,
} from "@mixto/core/formula";
import { randomRowFormula, seededRandom } from "@mixto/core/formula/random";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { POSTGRES_STORE_DIALECT } from "@mixto/platform";
import { compilePushdown } from "@mixto/query";
import { sourceWithFormulas } from "@mixto/query/formula";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const COLUMNS = [
  { name: "zona", type: "text" },
  { name: "canal", type: "text" },
  { name: "unidades", type: "integer" },
  { name: "monto", type: "decimal" },
  { name: "costo", type: "decimal" },
  { name: "tasa", type: "float" },
  { name: "dia", type: "date" },
  { name: "momento", type: "datetime" },
] as const satisfies readonly { name: string; type: FormulaType }[];
const DATETIMES: Readonly<Record<string, FormulaDatetime>> = { momento: "instant" };
const timezone = "America/Santiago";
const settings: FormulaSettings = { zone: zoneClock(timezone), weekStart: 7, today: "2031-03-15" };
const SOURCE = { sql: "select * from fuente.ventas", params: [] };
const CUTS: readonly FormulaColumnNode[] = [
  { kind: "column", name: "zona" },
  { kind: "column", name: "canal" },
];

/** Four zones (one empty) by two channels. */
const GROUPS = 8;

type Text = string | null;
/** Where it is asked. */
interface Base {
  readonly source: { readonly sql: string; readonly params: readonly QueryParam[] };
  readonly dialect: SqlDialect;
  /** The rows as their connector would deliver them. */
  readonly rows: (sql: string, params?: readonly QueryParam[]) => Promise<CommonValue[][]>;
}
let t: TestDatabase;
const postgres: Base = {
  source: SOURCE,
  dialect: POSTGRES_MANIFEST.dialect,
  rows: (sql, params = []) =>
    rowsOf(
      sql,
      params.map(({ value }) => value),
    ),
};

beforeAll(async () => {
  t = await createTestDatabase();
  await t.db.$client.query(
    `create schema fuente;
     create table fuente.ventas as
     select
       (array['norte','sur','Ñuble',null])[1 + i % 4] as zona,
       case when i % 3 = 0 then 'web' else 'tienda' end as canal,
       case when i % 17 = 0 then null else i % 9 - 2 end as unidades,
       case when i % 13 = 0 then null else ((i * 1009) % 10003)::numeric / 100 - 20 end as monto,
       case when i % 5 = 0 then null else (i % 50)::numeric / 4 end as costo,
       case when i % 19 = 0 then null else (i % 40) * 0.25::float8 end as tasa,
       date '2031-01-01' + (i % 90) as dia,
       timestamptz '2031-03-01 00:00:00+00' + i * interval '97 minutes' as momento
     from generate_series(1, 400) as i;`,
  );
}, 60_000);
afterAll(async () => {
  await t?.drop();
});

/** The rows as text, to read them as the connector would. */
async function rowsOf(text: string, params: readonly unknown[] = []): Promise<Text[][]> {
  const types = { getTypeParser: () => (value: string) => value };
  const query = { text, values: [...params], rowMode: "array" as const, types };
  const result = await t.db.$client.query(query as never);
  return (result as unknown as { rows: Text[][] }).rows;
}
const cellOf = (text: CommonValue | undefined, type: FormulaType): FormulaValue => {
  if (text === null || text === undefined) return null;
  if (type === "float") return Number(text);
  // A count may arrive as a number.
  if (typeof text === "number") return readValue(String(text), type);
  if (type === "boolean") return text === "t";
  if (type === "datetime") return new Date(`${text}:00`).toISOString();
  return readValue(text, type);
};

function read(text: string): FormulaNode {
  const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
  if (!parsed.ok) throw new Error(`${text}: ${JSON.stringify(parsed.problem)}`);
  return parsed.formula;
}
function check(formula: FormulaNode) {
  const checked = checkFormula(formula, {
    column: (name) => {
      const found = COLUMNS.find((column) => column.name === name);
      return found ? { type: found.type, magnitude: null } : null;
    },
    measure: () => null,
    table: () => false,
    variable: () => null,
  });
  if (!checked.ok) throw new Error(`${printFormula(formula)}: ${JSON.stringify(checked.problems)}`);
  return checked;
}

const EVERYTHING: AccessDecision = {
  rows: { kind: "all" },
  masked: [],
  hidden: [],
  required: [],
  compared: [],
};

/** The answer of a question by zone and channel: for each group, the value of each formula. */
async function ask(
  formulas: readonly FormulaNode[],
  access: AccessDecision | null = null,
  cuts = CUTS,
  { source, dialect, rows: rowsIn }: Base = postgres,
): Promise<Map<string, FormulaValue[]>> {
  const checked = formulas.map(check);
  const kinds = new Map<FormulaNode, FormulaKind>(checked.flatMap(({ kinds }) => [...kinds]));
  const planned = planFormulas(formulas, cuts);
  if (!planned.ok) throw new Error(planned.what);
  const { plan } = planned;
  const answers = await Promise.all(
    plan.groupings.map(async ({ cuts: kept, summaries }) => {
      const keep = kept.map((at) => cuts[at]?.name ?? "");
      const built = sourceWithFormulas(
        source,
        {
          columns: COLUMNS,
          keep,
          calculated: [],
          summaries,
          kinds,
          datetimes: DATETIMES,
          settings,
          timezone,
          keepOrder: false,
        },
        dialect,
        access,
      );
      const { sql, params } = compilePushdown(
        {
          filters: [],
          select: {
            kind: "groups",
            keys: keep.map((name) => ({ name, type: "text" })),
            measures: built.measures,
          },
          keepOrder: false,
        },
        built.source,
        dialect,
        built.access,
      );
      const rows = await rowsIn(sql, params);
      return new Map(
        rows.map((row) => {
          let at = keep.length;
          const values = built.measures.map(({ agg, column }): FormulaValue => {
            const type: FormulaType = agg.startsWith("count")
              ? "decimal"
              : (column?.type ?? "decimal");
            const value = cellOf(row[at], type);
            at += 1;
            if (agg !== "avg") return value;
            const count = cellOf(row[at], "decimal");
            at += 1;
            return average(value, count);
          });
          return [JSON.stringify(row.slice(0, keep.length)), values];
        }),
      );
    }),
  );
  const finals = formulas.map((formula) => compileFinal(formula, { plan, cuts, kinds, settings }));
  // The groups, letter by letter: there are databases that in a `distinct` merge upper and lower
  // case.
  const pairs = await rowsIn(`select zona, canal from (${source.sql}) as v`);
  const groups = [...new Set(pairs.map((row) => JSON.stringify(row.slice(0, cuts.length))))].map(
    (group): CommonValue[] => JSON.parse(group),
  );
  return new Map(
    groups.map((group) => [
      JSON.stringify(group),
      finals.map((final, i) =>
        readBack(
          final((grouping, summary) => {
            const kept = plan.groupings[grouping]?.cuts ?? [];
            const key = JSON.stringify(kept.map((at) => group[at]));
            const node = plan.groupings[grouping]?.summaries[summary];
            // A group without rows does not come: its sums are empty and its counts, zero.
            const none = node?.fn.startsWith("count") ? exactOf(0) : null;
            const found = answers[grouping]?.get(key);
            return found ? (found[summary] ?? null) : none;
          }),
          checked[i]?.type ?? "decimal",
        ),
      ),
    ]),
  );
}
const average = (sum: FormulaValue, count: FormulaValue): FormulaValue => {
  if (sum === null || typeof count !== "object" || count === null || count.n === 0n) return null;
  if (typeof sum === "number") return sum / Number(count.n);
  return typeof sum === "object" ? { ...sum, d: sum.d * count.n } : null;
};
const readBack = (value: FormulaValue, type: FormulaType) =>
  readValue(writeValue(value, type), type);

/** The same, from memory: each summary, adding row by row in the server. */
function summarize(node: FormulaCallNode, rows: readonly FormulaValue[][]): FormulaValue {
  const [what, when] = node.fn === "countrows" ? [undefined, node.args[0]] : node.args;
  const reader = (formula: FormulaNode) =>
    compileFormula<FormulaValue[]>(formula, {
      kinds: check(formula).kinds,
      settings,
      division: "float",
      leaf: (leaf) => {
        if (leaf.kind !== "column") return null;
        const at = COLUMNS.findIndex(({ name }) => name === leaf.name);
        return (row) => row[at] ?? null;
      },
    });
  const condition = when && reader(when);
  const kept = condition ? rows.filter((row) => condition(row) === true) : rows;
  if (!what) return exactOf(kept.length);
  const values = kept.map(reader(what)).filter((value) => value !== null);
  if (node.fn === "count") return exactOf(values.length);
  if (node.fn === "countunique") {
    // `5` and `5.00` are the same number.
    const same = (value: FormulaValue) =>
      typeof value === "object" && value !== null && isExact(value)
        ? String((value.n * 10n ** 60n) / value.d)
        : writeValue(value, "decimal");
    return exactOf(new Set(values.map(same)).size);
  }
  const numbers = values as (Exact | number)[];
  const [first, ...rest] = numbers;
  if (first === undefined) return null;
  const join = (test: (a: number, b: number) => boolean) =>
    rest.reduce<Exact | number>(
      (best, one) => (test(toFloat(one) ?? 0, toFloat(best) ?? 0) ? one : best),
      first,
    );
  if (node.fn === "min") return join((a, b) => a < b);
  if (node.fn === "max") return join((a, b) => a > b);
  const sum = rest.reduce<Exact | number>(
    (all, one) =>
      isExact(all) && isExact(one) ? add(all, one) : (toFloat(all) ?? 0) + (toFloat(one) ?? 0),
    first,
  );
  return node.fn === "average" ? average(sum, exactOf(values.length)) : sum;
}

const close = (a: FormulaValue, b: FormulaValue): boolean => {
  if (a === null || b === null || typeof a === "boolean") return a === b;
  const [x, y] = [toFloat(a as Exact), toFloat(b as Exact)];
  if (x === null || y === null) return x === y;
  return Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y));
};
const shown = (value: FormulaValue) => value && writeValue(value, "decimal");

describe.each([
  ["en la fuente", POSTGRES_MANIFEST.dialect],
  ["en la copia que guarda la app", POSTGRES_STORE_DIALECT],
])("contra SQL escrito a mano, %s", (_where, dialect) => {
  it.each([
    [
      "ROUND((SUM([monto]) - SUM([costo])) / SUM([monto]), 6)",
      "round((sum(monto) - sum(costo)) / nullif(sum(monto), 0), 6)",
    ],
    [
      "ROUND(SUM([unidades] * [monto], [monto] > 0) / COUNTROWS(), 6)",
      "round(sum(unidades * monto) filter (where monto > 0) / count(*), 6)",
    ],
    [
      "ROUND(SUM([monto]) / TOTAL(SUM([monto])), 6)",
      "round(sum(monto) / (select sum(monto) from fuente.ventas), 6)",
    ],
    [
      'COUNTUNIQUE(PERIODSTART([momento], "week"))',
      `count(distinct date_trunc('week', (momento at time zone '${timezone}') + interval '1 day'))`,
    ],
    ["ROUND(AVERAGE([costo]), 6)", "round(avg(costo), 6)"],
    ["MAX(IFEMPTY([monto], 0) - [unidades])", "max(coalesce(monto, 0) - unidades)"],
  ])("%s", async (formula, sql) => {
    const answer = await ask([read(formula)], null, CUTS, { ...postgres, dialect });
    const rows = await rowsOf(
      `select zona, canal, (${sql})::text from fuente.ventas group by zona, canal`,
    );
    expect(rows.length).toBe(answer.size);
    for (const [zona, canal, value] of rows) {
      const [found] = answer.get(JSON.stringify([zona, canal])) ?? [];
      expect(shown(found ?? null) === null ? null : Number(shown(found ?? null))).toBe(
        value === null || value === undefined ? null : Number(value),
      );
    }
  });
});

/** Random formulas on that database, against its rows added one by one in the server. */
async function compareAtRandom(base: Base): Promise<void> {
  // Where the source rounds an approximate one on writing it, they are not summarized
  // (`textRoundsFloats`).
  const floats = base.dialect.grouping?.textRoundsFloats !== true;
  const numbers: readonly FormulaType[] = floats
    ? ["integer", "decimal", "float"]
    : ["integer", "decimal"];
  const columns = COLUMNS.filter(({ name }) => name !== "momento");
  const { upper, lower } = base.dialect.formulas ?? {};
  /** There are sources that do not change case well, and do not declare it. */
  const isWritten = (formula: FormulaNode) =>
    (upper !== undefined && lower !== undefined) || !/UPPER|LOWER/.test(printFormula(formula));
  const random = seededRandom(228);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const summary = (): FormulaNode => {
    const fn = pick(["sum", "average", "count", "countunique", "min", "max", "countrows"]);
    const row = (types: readonly FormulaType[]) => {
      // Without a column, a summary does not say which rows it is of.
      for (;;) {
        const formula = randomRowFormula(types, { random, columns, depth: 4 });
        if (check(formula).level === "row" && isWritten(formula)) return formula;
      }
    };
    const args = fn === "countrows" ? [] : [row(numbers)];
    if (random() < 0.4) args.push(row(["boolean"]));
    return { kind: "call", fn, args };
  };
  const formulas = Array.from({ length: 120 }, (): FormulaNode => {
    const inside = summary();
    const cuts = CUTS.filter(() => random() < 0.5);
    const other: FormulaNode =
      random() < 0.5
        ? { kind: "call", fn: "total", args: [inside, ...cuts] }
        : random() < 0.5
          ? {
              kind: "call",
              fn: "ifempty",
              args: [summary(), { kind: "value", type: "integer", value: "0" }],
            }
          : summary();
    return {
      kind: "call",
      fn: pick(["add", "subtract", "multiply", "divide"]),
      args: [inside, other],
    };
  });
  const rows = (await base.rows(base.source.sql)).map((row) =>
    COLUMNS.map(({ type }, at) => (type === "datetime" ? null : cellOf(row[at], type))),
  );
  const different: string[] = [];
  let compared = 0;
  for (let at = 0; at < formulas.length; at += 20) {
    const group = formulas.slice(at, at + 20);
    const answer = await ask(group, null, CUTS, base);
    for (const [key, values] of answer) {
      const cut = JSON.parse(key) as Text[];
      group.forEach((formula, i) => {
        const { kinds, type } = check(formula);
        const planned = planFormulas([formula], CUTS);
        if (!planned.ok) throw new Error(planned.what);
        const { plan } = planned;
        const expected = compileFinal(formula, { plan, cuts: CUTS, kinds, settings })(
          (grouping, position) => {
            const { cuts: kept, summaries } = plan.groupings[grouping] ?? {};
            const node = summaries?.[position];
            if (!node || !kept) throw new Error("fuera del plan");
            return summarize(
              node,
              rows.filter((row) => kept.every((c) => row[c] === cut[c])),
            );
          },
        );
        const [wanted, found] = [readBack(expected, type), values[i] ?? null];
        compared += 1;
        if (!close(wanted, found)) {
          different.push(
            `${printFormula(formula)} en ${key}: ${shown(wanted)} y no ${shown(found)}`,
          );
        }
      });
    }
  }
  expect(different).toEqual([]);
  // Each formula, on each pair of zone and channel.
  expect(compared).toBe(formulas.length * GROUPS);
}

describe("contra la cuenta fila por fila", () => {
  it("con fórmulas al azar", { timeout: 60_000 }, async () => {
    await compareAtRandom(postgres);
  });
});

describe("la política de fila", () => {
  const only = (...values: string[]): AccessDecision => ({
    ...EVERYTHING,
    rows: { kind: "filtered", filters: [{ column: "zona", type: "text", values }] },
  });

  it("limita los resúmenes, también los de `TOTAL`", async () => {
    const answer = await ask([read("TOTAL(COUNTROWS())")], only("norte"));
    expect(shown(answer.get('["norte","web"]')?.[0] ?? null)).toBe("100");
  });

  it("una fila escondida que haría fallar la cuenta no la hace fallar", async () => {
    // It passes the cap of a text only where the zone is "sur".
    const many = `"${"s".repeat(400)}"`;
    const fails = `COUNTUNIQUE(REPLACE(REPLACE(MID([zona], 1, 1) & "", "s", ${many}), "s", ${many}))`;
    await expect(ask([read(fails)])).rejects.toThrow();
    const answer = await ask([read(fails)], only("norte"));
    expect(shown(answer.get('["norte","web"]')?.[0] ?? null)).toBe("1");
  });

  it("si no se puede aplicar, no llega a la fuente ni muestra el valor de una fila", async () => {
    const wrong: readonly AccessDecision[] = [
      {
        ...EVERYTHING,
        rows: { kind: "filtered", filters: [{ column: "zona", type: "number", values: ["1"] }] },
      },
      { ...EVERYTHING, compared: [{ column: "monto", type: "text" }] },
    ];
    for (const access of wrong) {
      await expect(ask([read("COUNTROWS()")], access)).rejects.toMatchObject({
        details: { reason: "access_policy_not_applicable" },
      });
    }
  });
});

for (const [service, variable, connector] of [
  ["mysql", "TEST_MYSQL_URL", createMysqlConnector],
  ["mariadb", "TEST_MARIADB_URL", createMariadbConnector],
] as const) {
  serviceSuite(service, [variable], `las fórmulas de una pregunta sobre ${service}`, () => {
    let db: MysqlDatabase;
    let session: ConnectorSession;
    let base: Base;
    let turn: Promise<unknown> = Promise.resolve();
    beforeAll(async () => {
      db = await createMysqlDatabase(variable);
      // Texts are compared without looking at case: formulas and groups do look at it.
      await db.admin.query(
        `CREATE TABLE ventas (zona VARCHAR(20) COLLATE utf8mb4_general_ci, canal VARCHAR(20) COLLATE utf8mb4_general_ci,
           unidades INT, monto DECIMAL(12,2), costo DECIMAL(12,2), tasa DOUBLE, dia DATE, momento TIMESTAMP(3))`,
      );
      const rows = Array.from({ length: 400 }, (_, at) => {
        const i = at + 1;
        const or = (period: number, value: string | number) => (i % period === 0 ? null : value);
        const day = new Date(Date.UTC(2031, 0, 1 + (i % 90))).toISOString().slice(0, 10);
        return [
          ["norte", "sur", "Norte", null][i % 4],
          i % 3 === 0 ? "web" : "tienda",
          or(17, (i % 9) - 2),
          or(13, (((i * 1009) % 10003) / 100 - 20).toFixed(2)),
          or(5, ((i % 50) / 4).toFixed(2)),
          or(19, (i % 40) * 0.25),
          day,
          `${day} 10:00:00`,
        ];
      });
      await db.admin.query("INSERT INTO ventas VALUES ?", [rows]);
      const created: AnyConnector = connector();
      session = await created.open(db.reader, testContext());
      const { manifest } = created;
      if (manifest.family !== "sql") throw new Error("no es una base");
      base = {
        source: { sql: "SELECT * FROM ventas", params: [] },
        dialect: manifest.dialect,
        // A session does one thing at a time.
        rows: (sql, params = []) => {
          const answer = turn.then(() => readAll(sql, params));
          turn = answer.catch(() => {});
          return answer;
        },
      };
      const readAll = async (sql: string, params: readonly QueryParam[]) => {
        const limits = { maxRows: 1000, maxBatchRows: 1000, timeoutMs: 30_000 };
        const call = { signal: new AbortController().signal };
        const cursor = await session.execute?.({ sql, params, limits }, call);
        if (cursor === undefined) throw new Error("la sesión no trae execute");
        const found: CommonValue[][] = [];
        try {
          for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
            found.push(...batch.map((row) => [...row]));
          }
        } finally {
          await cursor.close();
        }
        return found;
      };
    }, 60_000);
    afterAll(async () => {
      await session?.close();
      await db?.drop();
    });

    it("con fórmulas al azar", { timeout: 60_000 }, async () => {
      await compareAtRandom(base);
    });

    it("una fila escondida que haría fallar la cuenta no la hace fallar", async () => {
      const only: AccessDecision = {
        ...EVERYTHING,
        rows: { kind: "filtered", filters: [{ column: "zona", type: "text", values: ["norte"] }] },
      };
      const many = `"${"s".repeat(400)}"`;
      const fails = `COUNTUNIQUE(REPLACE(REPLACE(MID([zona], 1, 1) & "", "s", ${many}), "s", ${many}))`;
      await expect(ask([read(fails)], null, CUTS, base)).rejects.toThrow();
      const answer = await ask([read(fails), read("TOTAL(COUNTROWS())")], only, CUTS, base);
      expect(answer.get('["norte","web"]')?.map(shown)).toEqual(["1", "100"]);
    });
  });
}

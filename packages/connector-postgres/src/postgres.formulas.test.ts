/**
 * The formula templates in Postgres (ADR 0228, point 9), against a real Postgres. That they give the
 * same as the server is checked by the conformance suite; here, that that check works: with a badly
 * written, and plausible, template the case list finds it. It needs TEST_DATABASE_URL.
 */
import {
  type AnyConnector,
  type ConnectorContext,
  type ConnectorSession,
  type FormulaOperation,
  POSTGRES_FORMULAS,
  type Row,
  type SourceFormulas,
} from "@mixto/connectors";
import {
  type ConformanceSource,
  compareFormulas,
  conformanceFixture,
  FormulaComparison,
} from "@mixto/connectors/conformance";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresConnector } from "./connector";
import { POSTGRES_MANIFEST } from "./manifest";
import { CONFORMANCE_SCHEMA, postgresHarness } from "./testing";

const connector: AnyConnector = createPostgresConnector();
const fixture = conformanceFixture([], { formulas: true });
const table = fixture.formulas;
const LIMITS = { maxRows: 1000, maxBatchRows: 1000, timeoutMs: 30_000 };

let source: ConformanceSource;
let session: ConnectorSession;

const context = (): ConnectorContext => ({
  signal: new AbortController().signal,
  network: source.network,
  log: { debug() {}, info() {}, warn() {}, error() {} },
});

beforeAll(async () => {
  source = await postgresHarness().start(fixture);
  session = await connector.open(source.config, context());
}, 60_000);
afterAll(async () => {
  await session?.close();
  await source?.stop();
});

function comparison(formulas: SourceFormulas): FormulaComparison {
  if (!table) throw new Error("falta la tabla de las fórmulas");
  return new FormulaComparison(
    { ...POSTGRES_MANIFEST.dialect, formulas },
    table,
    [CONFORMANCE_SCHEMA, table.name],
    async ({ sql, params }) => {
      if (!session.execute) throw new Error("la sesión no trae execute");
      const call = { signal: new AbortController().signal };
      const cursor = await session.execute({ sql, params, limits: LIMITS }, call);
      const rows: Row[] = [];
      try {
        for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
          rows.push(...batch);
        }
      } finally {
        await cursor.close();
      }
      return rows;
    },
  );
}

/**
 * Those that do not change the result of a formula: what they look after and where it is tested.
 */
const NOT_BY_VALUE: Partial<Record<FormulaOperation, string>> = {
  text: "la intercalación de un texto escrito: la de la columna ya manda",
  once: "sin `OFFSET 0` la consulta crece y da lo mismo: lo mide la prueba de abajo",
};

const WRONG: Partial<Record<FormulaOperation, string>> = {
  barrier: "{0}",
  exact: "{0}",
  float: "CAST({0} AS real)",
  fifteen: "ROUND(CAST({0} AS numeric), 12)",
  divide: "({0} / {1})",
  round: "CAST(ROUND(CAST({0} AS double precision) * POWER(10, {1})) / POWER(10, {1}) AS numeric)",
  floor: "TRUNC({0})",
  ceiling: "ROUND({0})",
  truncate: "ROUND({0})",
  whole: "CAST({0} + 1 AS integer)",
  concat: "CONCAT({0}, {1})",
  length: "OCTET_LENGTH({0})",
  left: "LEFT({0}, {1} + 1)",
  right: "RIGHT({0}, {1} + 1)",
  mid: "SUBSTRING({0} FROM {1} + 1 FOR {2})",
  upper: "UPPER({0})",
  lower: "LOWER({0})",
  contains: "({0} LIKE '%' || {1} || '%')",
  starts_with: "({0} LIKE {1} || '%')",
  replace: "REPLACE({0}, {2}, {1})",
  too_long: "CAST({0} AS text)",
  instant_clock: "({0} AT TIME ZONE {1})",
  clock_date: "CAST({0} + INTERVAL '1 hour' AS date)",
  clock_hour: "EXTRACT(MINUTE FROM {0})",
  year: "EXTRACT(ISOYEAR FROM {0})",
  quarter: "CEILING(EXTRACT(MONTH FROM {0}) / 4)",
  month: "EXTRACT(MONTH FROM {0} + 1)",
  day: "EXTRACT(DAY FROM {0} + 1)",
  weekday: "(EXTRACT(DOW FROM {0}) + {1})",
  make_date:
    "CASE WHEN {0} BETWEEN 1 AND 9999 AND {1} BETWEEN 1 AND 12 AND {2} BETWEEN 1 AND 28 " +
    "THEN make_date(CAST({0} AS integer), CAST({1} AS integer), CAST({2} AS integer)) END",
  week_start: "({0} - CAST(EXTRACT(ISODOW FROM {0}) AS integer) + 1 - {1})",
  month_start: "CAST(date_trunc('quarter', CAST({0} AS timestamp)) AS date)",
  quarter_start: "CAST(date_trunc('month', CAST({0} AS timestamp)) AS date)",
  year_start: "CAST(date_trunc('quarter', CAST({0} AS timestamp)) AS date)",
  add_days: "({0} + {1})",
  add_months: "CAST(CAST({0} AS timestamp) + make_interval(months => {1}) AS date)",
  diff_days: "({0} - {1})",
  diff_weeks: "(({1} - {0}) / 7 + {2} - {2})",
  diff_months: "(({1} - {0}) / 30)",
  diff_quarters: "(({1} - {0}) / 91)",
  diff_years: "(({1} - {0}) / 365)",
};

describe("la lista de casos encuentra una plantilla rota", () => {
  it("cada operación tiene su versión rota, o dice por qué no", () => {
    expect([...Object.keys(WRONG), ...Object.keys(NOT_BY_VALUE)].sort()).toEqual(
      Object.keys(POSTGRES_FORMULAS).sort(),
    );
  });

  it("con las de verdad no hay diferencias", async () => {
    const real = comparison(POSTGRES_FORMULAS);
    expect(await compareFormulas(real, 0)).toEqual([]);
    expect([...real.notInSource]).toEqual([]);
  }, 60_000);

  it.each(Object.entries(WRONG))(
    "%s",
    async (operation, template) => {
      const broken = comparison({ ...POSTGRES_FORMULAS, [operation]: template });
      expect(await compareFormulas(broken, 0)).not.toEqual([]);
    },
    60_000,
  );
});

describe("lo que cuesta prepararla", () => {
  it("una fórmula muy anidada no multiplica la consulta", async () => {
    // Each `DATEADD` writes its argument six times: without `once`, 6^30.
    let text = "[alta]";
    for (let i = 0; i < 30; i += 1) text = `DATEADD(${text}, [piso], "month")`;
    const deep = comparison(POSTGRES_FORMULAS);
    const place = { timezone: "UTC", weekStart: 1 } as const;
    expect(await deep.compare(deep.written([text]), place)).toEqual([]);
  }, 60_000);
});

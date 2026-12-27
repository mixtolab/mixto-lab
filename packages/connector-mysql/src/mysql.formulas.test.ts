/**
 * Las plantillas de las fórmulas en MySQL (ADR 0228, punto 9, y ADR 0266), contra un MySQL de verdad.
 * Que den lo mismo que el servidor lo comprueba la suite de conformidad. Aquí, que esa comprobación
 * sirve (con una plantilla mal escrita, y verosímil, la encuentra) y que en el borde de lo que guarda la
 * base una cuenta da la cifra exacta o falla. Necesita TEST_MYSQL_URL.
 */
import {
  type AnyConnector,
  type CommonValue,
  type ConnectorSession,
  type FormulaOperation,
  parameterTypeKey,
  placeholder,
  type QueryParam,
  type Row,
  type SourceFormulas,
  type SqlDialect,
} from "@mixto/connectors";
import {
  type ConformanceSource,
  compareFormulas,
  conformanceFixture,
  FormulaComparison,
} from "@mixto/connectors/conformance";
import { formulaSql, writeFragment } from "@mixto/connectors/formula";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { zoneClock } from "@mixto/core";
import {
  add,
  checkFormula,
  compareNumbers,
  type Exact,
  exactOf,
  exactOfFloat,
  type FormulaType,
  isExact,
  multiply,
  negate,
  parseFormula,
  readValue,
  round,
} from "@mixto/core/formula";
import { seededRandom } from "@mixto/core/formula/random";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMysqlConnector } from "./connector";
import { MYSQL_EXACT_NUMBERS, MYSQL_FORMULAS } from "./formulas";
import { MYSQL_MANIFEST } from "./manifest";
import { mysqlHarness, testContext } from "./testing";
import { createTestDatabase, type TestDatabase } from "./testing/database";

const LIMITS = { maxRows: 1000, maxBatchRows: 1000, timeoutMs: 30_000 };
const dialectWith = (formulas: SourceFormulas): SqlDialect => ({
  ...MYSQL_MANIFEST.dialect,
  formulas,
});

async function rowsOf(session: ConnectorSession, sql: string, params: readonly QueryParam[]) {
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
}

/** Las que no cambian el resultado de una fórmula: qué cuidan y dónde se prueba. */
const NOT_BY_VALUE: Partial<Record<FormulaOperation, string>> = {
  text: "la intercalación de un texto escrito: la de la columna ya manda",
  once: "sin `LIMIT` MySQL podría copiar la parte, y da lo mismo: lo mide la prueba de abajo",
};

const WRONG: Partial<Record<FormulaOperation, string>> = {
  barrier: "{0}",
  exact: "CAST({0} AS DECIMAL(5,0))",
  float: "CAST({0} AS FLOAT)",
  fifteen: "ROUND(CAST({0} AS DECIMAL(65,30)), 12)",
  short_float: "{0}",
  fits: "{0} * 1.1",
  multiply: "ROUND({0} * {1}, 12)",
  condition: "({0} IS NOT NULL)",
  divide: "({0} DIV {1})",
  round: "TRUNCATE({0}, {1})",
  floor: "TRUNCATE({0}, 0)",
  ceiling: "ROUND({0})",
  truncate: "ROUND({0})",
  whole: "CAST({0} + 1 AS SIGNED)",
  concat: "CONCAT_WS('', {0}, {1})",
  length: "LENGTH({0})",
  left: "LEFT({0}, {1} + 1)",
  right: "RIGHT({0}, {1} + 1)",
  mid: "SUBSTRING({0}, {1} + 1, {2})",
  contains: "({0} LIKE CONCAT('%', {1}, '%'))",
  starts_with: "({0} LIKE CONCAT({1}, '%'))",
  replace: "REPLACE({0}, {2}, {1})",
  too_long: "CAST({0} AS CHAR)",
  clock_date: "CAST(DATE_ADD({0}, INTERVAL 1 HOUR) AS DATE)",
  clock_hour: "MINUTE({0})",
  year: "LEFT(YEARWEEK({0}, 3), 4)",
  quarter: "CEILING(MONTH({0}) / 4)",
  month: "MONTH(DATE_ADD({0}, INTERVAL 1 DAY))",
  day: "DAY(DATE_ADD({0}, INTERVAL 1 DAY))",
  weekday: "(DAYOFWEEK({0}) + {1})",
  make_date: "CAST(CONCAT_WS('-', {0}, {1}, LEAST({2}, 28)) AS DATE)",
  week_start: "DATE_SUB({0}, INTERVAL WEEKDAY({0}) + {1} DAY)",
  month_start: "LAST_DAY({0})",
  quarter_start: "DATE_SUB({0}, INTERVAL DAY({0}) - 1 DAY)",
  year_start: "MAKEDATE(YEAR({0}), 1)",
  add_days: "DATE_ADD({0}, INTERVAL {1} DAY)",
  add_months: "DATE_ADD({0}, INTERVAL {1} * 30 DAY)",
  diff_days: "DATEDIFF({0}, {1})",
  diff_weeks: "(DATEDIFF({1}, {0}) DIV 7 + {2} - {2})",
  diff_months: "TIMESTAMPDIFF(MONTH, {0}, {1})",
  diff_quarters: "TIMESTAMPDIFF(QUARTER, {0}, {1})",
  diff_years: "TIMESTAMPDIFF(YEAR, {0}, {1})",
};

serviceSuite("mysql", ["TEST_MYSQL_URL"], "las fórmulas en MySQL", () => {
  const connector: AnyConnector = createMysqlConnector();

  describe("la lista de casos encuentra una plantilla rota", () => {
    const { instantRange } = mysqlHarness();
    const fixture = conformanceFixture(["time"], { formulas: true, instantRange });
    let source: ConformanceSource;
    let session: ConnectorSession;

    beforeAll(async () => {
      source = await mysqlHarness().start(fixture);
      session = await connector.open(source.config, testContext());
    }, 60_000);
    afterAll(async () => {
      await session?.close();
      await source?.stop();
    });

    const comparison = (formulas: SourceFormulas) => {
      const path = source.formulasPath?.();
      if (!fixture.formulas || !path) throw new Error("falta la tabla de las fórmulas");
      return new FormulaComparison(dialectWith(formulas), fixture.formulas, path, (query) =>
        rowsOf(session, query.sql, query.params),
      );
    };

    it("cada operación tiene su versión rota, o dice por qué no", () => {
      expect([...Object.keys(WRONG), ...Object.keys(NOT_BY_VALUE)].sort()).toEqual(
        Object.keys(MYSQL_FORMULAS).sort(),
      );
    });

    it("con las de verdad no hay diferencias, y falta solo lo que MySQL no puede", async () => {
      const real = comparison(MYSQL_FORMULAS);
      expect(await compareFormulas(real, 0)).toEqual([]);
      expect([...real.notInSource].sort()).toEqual(["instant_clock", "size", "upper"]);
      // Las que piden más cifras que las que guarda, y ninguna otra: dos por cada zona.
      expect(real.tooManyDigits).toBe(8);
    }, 60_000);

    it.each(Object.entries(WRONG))(
      "%s",
      async (operation, template) => {
        const broken = comparison({ ...MYSQL_FORMULAS, [operation]: template });
        expect(await compareFormulas(broken, 0)).not.toEqual([]);
      },
      60_000,
    );

    it("una fórmula muy anidada no multiplica la consulta", async () => {
      let text = "[alta]";
      for (let i = 0; i < 20; i += 1) text = `DATEADD(${text}, [piso], "month")`;
      const deep = comparison(MYSQL_FORMULAS);
      const place = { timezone: "UTC", weekStart: 1 } as const;
      expect(await deep.compare(deep.written([text]), place)).toEqual([]);
    }, 60_000);
  });

  describe("en el borde de lo que guarda la base, la cifra exacta o una falla", () => {
    const TYPES: Readonly<Record<string, FormulaType>> = {
      a: "decimal",
      b: "decimal",
      c: "decimal",
      d: "decimal",
      x: "float",
      y: "float",
    };
    const ROWS = 400;
    const random = seededRandom(23);
    const digits = (count: number) =>
      Array.from({ length: count }, () => Math.floor(random() * 10)).join("");
    /** Con cualquier cantidad de cifras de cada lado, también las que llenan la columna. */
    const decimal = () => {
      const whole = digits(Math.floor(random() ** 3 * 36));
      const decimals = digits(Math.floor(random() ** 1.5 * 31));
      return `${random() < 0.5 ? "-" : ""}${whole || "0"}.${decimals || "0"}`;
    };
    const float = (i: number): number => {
      const sign = random() < 0.5 ? -1 : 1;
      const power = Math.floor(random() * 62) - 28;
      // Un empate en la cifra 16, una potencia de diez con sus vecinos, o cualquiera.
      if (i % 3 === 0)
        return sign * Number(`${1 + Math.floor(random() * 9)}.${digits(14)}5e${power}`);
      const near = 10 ** power * (1 + (Math.floor(random() * 5) - 2) * Number.EPSILON);
      return sign * (i % 3 === 1 ? near : (random() * 10) ** 3);
    };
    /** Las 15 cifras de un aproximado como exacto, y a veces corrido en el último decimal. */
    const beside = (value: number): string | null => {
      const { n, d, scale } = exactOfFloat(value);
      if (scale > 30 || Math.abs(value) >= 1e34) return null;
      const units = (n * 10n ** 30n) / d + BigInt(Math.floor(random() * 3) - 1);
      const text = String(units < 0n ? -units : units).padStart(31, "0");
      return `${units < 0n ? "-" : ""}${text.slice(0, -30)}.${text.slice(-30)}`;
    };
    const values = Array.from({ length: ROWS }, (_, i) => {
      const x = float(i);
      const a = decimal();
      // Con 15 decimales cada uno y entre los dos 35 cifras enteras: lo más largo que MySQL
      // multiplica directo, aunque a cada número le saque los decimales que cree que sobran.
      const wide = i % 36;
      const c = `${digits(wide) || "0"}.${digits(15)}`;
      const d = `${digits(35 - wide) || "0"}.${digits(15)}`;
      // Muchas veces casi el mismo número de los dos lados: ahí se ve si dos vecinos se confunden.
      const b = i % 4 === 0 ? a : i % 4 === 1 ? (beside(x) ?? decimal()) : decimal();
      return { a, b, c, d, x, y: i % 2 === 0 ? x * (1 + 2e-15) : float(i) };
    });

    let db: TestDatabase;
    let session: ConnectorSession;
    beforeAll(async () => {
      db = await createTestDatabase("TEST_MYSQL_URL");
      await db.admin.query(
        "CREATE TABLE bordes (id INT PRIMARY KEY, a DECIMAL(65,30), b DECIMAL(65,30), c DECIMAL(65,30), d DECIMAL(65,30), x DOUBLE, y DOUBLE)",
      );
      for (const [i, { a, b, c, d, x, y }] of values.entries()) {
        const row = [i, a, b, c, d, x, y];
        await db.admin.execute("INSERT INTO bordes VALUES (?, ?, ?, ?, ?, ?, ?)", row);
      }
      session = await connector.open(db.reader, testContext());
    }, 60_000);
    afterAll(async () => {
      await session?.close();
      await db?.drop();
    });

    /** Lo que da la fórmula en una fila, o `fails`. */
    async function calculate(text: string) {
      const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.problem));
      const checked = checkFormula(parsed.formula, {
        column: (name) => (TYPES[name] ? { type: TYPES[name], magnitude: null } : null),
        measure: () => null,
        table: () => false,
        variable: () => null,
      });
      if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
      const { dialect } = MYSQL_MANIFEST;
      const params: QueryParam[] = [];
      const fragment = formulaSql(parsed.formula, {
        dialect,
        kinds: checked.kinds,
        column: ({ name }) => ({ sql: `f.${name}` }),
        settings: { zone: zoneClock("UTC"), weekStart: 1, today: "2031-05-06" },
        timezone: "UTC",
      });
      const sql = writeFragment(fragment, ({ type, value }) => {
        const param = { name: `p${params.length + 1}`, type, value } as QueryParam;
        params.push(param);
        const typed = parameterTypeKey(type, value) !== undefined;
        return placeholder(dialect, params.length, param, { typed });
      });
      return async (row: number) => {
        // Por una tabla de paso: ahí es donde la base recorta callada lo que no cabe.
        const inner = `SELECT ${sql} AS r FROM bordes AS f WHERE f.id = ${row} LIMIT 1`;
        const query = `SELECT t.r FROM (${inner}) AS t`;
        try {
          const [[value = null] = []] = await rowsOf(session, query, params);
          return value;
        } catch {
          return "fails" as const;
        }
      };
    }

    const { whole, decimals } = MYSQL_EXACT_NUMBERS;
    const holds = (value: Exact) => {
      const size = value.n < 0n ? -value.n : value.n;
      return size <= (10n ** BigInt(whole) - 1n) * value.d;
    };
    const exact = (text: string): Exact => {
      const found = exactOf(text);
      if (found === null) throw new Error(`${text} no es un número`);
      return found;
    };
    const isSame = (found: CommonValue, wanted: Exact) => {
      const value = found === "fails" ? null : readValue(found, "decimal");
      return (
        typeof value === "object" &&
        value !== null &&
        isExact(value) &&
        compareNumbers(value, wanted) === 0
      );
    };
    const decimalsIn = (text: string) => /\.(\d*?)0*$/.exec(text)?.[1]?.length ?? 0;
    type Edge = (typeof values)[number];
    const inRange = (value: number, largest: number) =>
      value === 0 || (Math.abs(value) >= 1e-29 && Math.abs(value) < largest);

    /** Qué tiene que dar cada fila: el número exacto, o que falla. */
    const NUMBERS: readonly (readonly [string, (row: Edge) => Exact | "fails"])[] = [
      [
        "[a] * [b]",
        ({ a, b }) =>
          decimalsIn(a) + decimalsIn(b) <= decimals ? multiply(exact(a), exact(b)) : "fails",
      ],
      ["[c] * [d]", ({ c, d }) => multiply(exact(c), exact(d))],
      ["[a] + [b]", ({ a, b }) => add(exact(a), exact(b))],
      ["[a] - [b]", ({ a, b }) => add(exact(a), negate(exact(b)))],
      // Se pasa a la mitad y vuelve: solo importa el total.
      ["[a] + [c] + [d] - ([c] + [d])", ({ a }) => exact(a)],
      [
        "[a] + [a] + [a] - [b]",
        ({ a, b }) => add(multiply(exact(a), exact("3")), negate(exact(b))),
      ],
      ["ROUND([a], 0)", ({ a }) => round(exact(a), 0)],
      ["ROUND([a], -1)", ({ a }) => round(exact(a), -1)],
      ["ROUND([x], 12)", ({ x }) => (inRange(x, 1e35) ? round(exactOfFloat(x), 12) : "fails")],
      ["FLOOR([x])", ({ x }) => (inRange(x, 1e35) ? round(exactOfFloat(x), 0, "down") : "fails")],
      ["CEILING([x])", ({ x }) => (inRange(x, 1e35) ? round(exactOfFloat(x), 0, "up") : "fails")],
    ];
    it.each(NUMBERS)(
      "%s",
      async (text, expected) => {
        const at = await calculate(text);
        let failed = 0;
        for (const [i, row] of values.entries()) {
          const wanted = expected(row);
          const found = await at(i);
          if (wanted === "fails" || !holds(wanted)) {
            failed += 1;
            expect(found, `${text} en ${JSON.stringify(row)}`).toBe("fails");
            continue;
          }
          const same = isSame(found, wanted);
          expect(same, `${text} en ${JSON.stringify(row)} dio ${JSON.stringify(found)}`).toBe(true);
        }
        expect(failed).toBeLessThan(ROWS / 2);
      },
      60_000,
    );

    it("una fórmula larga corre, y la que sola ya no cabe no se escribe", async () => {
      const inner = (times: number) =>
        Array.from({ length: times }).reduce<string>((one) => `((${one} + [c]) * 1 - [c])`, "[c]");
      let times = 1;
      for (; times < 33; times += 1) {
        try {
          await calculate(inner(times));
        } catch (error) {
          expect(error).toMatchObject({
            details: { reason: "formula_not_in_source", operation: "size" },
          });
          break;
        }
      }
      expect(times).toBeGreaterThan(8);
      expect(times).toBeLessThan(33);
      const c = values[0]?.c ?? "";
      // `calculate` pone uno más alrededor: solo la más larga puede no caber, y entonces falla.
      for (let length = 1; length < times; length += 1) {
        const found = await (await calculate(inner(length)))(0);
        if (found !== "fails" || length < times - 1) expect(isSame(found, exact(c))).toBe(true);
      }
    }, 60_000);

    it("una suma de muchas columnas no anida", async () => {
      const some = `(${Array.from({ length: 80 }, () => "[c]").join(" + ")})`;
      const at = await calculate([some, some, some].join(" + "));
      expect(isSame(await at(0), multiply(exact(values[0]?.c ?? ""), exact("240")))).toBe(true);
    });

    const COMPARISONS: readonly (readonly [string, (row: Edge) => boolean])[] = [
      ["[x] = [y]", ({ x, y }) => compareNumbers(x, y) === 0],
      ["[x] < [y]", ({ x, y }) => compareNumbers(x, y) < 0],
      ["[x] >= [a]", ({ x, a }) => compareNumbers(x, exact(a)) >= 0],
      ["[x] = [b]", ({ x, b }) => compareNumbers(x, exact(b)) === 0],
      ["[b] > [x]", ({ x, b }) => compareNumbers(exact(b), x) > 0],
      ["[a] <> [x]", ({ x, a }) => compareNumbers(x, exact(a)) !== 0],
      ["IN([x], 0, [y])", ({ x, y }) => x === 0 || compareNumbers(x, y) === 0],
    ];
    it.each(COMPARISONS)(
      "%s",
      async (text, expected) => {
        const at = await calculate(text);
        for (const [i, row] of values.entries()) {
          expect(await at(i), `${text} en ${JSON.stringify(row)}`).toBe(expected(row) ? 1 : 0);
        }
      },
      60_000,
    );
  });
});

/**
 * The formula templates in SQL Server (ADR 0228, point 9, and 0291), against a real server. That they give
 * the same as the app's server is checked by the conformance suite. Here, that that check works (with a badly
 * written, and plausible, template it finds it) and that at the edge of what the database stores a sum gives
 * the exact figure or fails. It needs TEST_SQLSERVER_URL.
 */
import {
  type AnyConnector,
  type CommonValue,
  type ConnectorSession,
  columnValueSql,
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
import { createSqlServerConnector } from "./connector";
import { SQLSERVER_FORMULAS } from "./formulas";
import { SQLSERVER_MANIFEST } from "./manifest";
import { sqlServerHarness, testContext } from "./testing";
import { createTestDatabase, type TestDatabase } from "./testing/database";

const LIMITS = { maxRows: 1000, maxBatchRows: 1000, timeoutMs: 30_000 };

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

type Broken = Partial<Record<FormulaOperation, string>>;
/** A broken, and plausible, version of each operation. */
const WRONG: Broken = {
  exact: "CAST({0} AS decimal(5,0))",
  float: "CAST({0} AS real)",
  fifteen: "ROUND(CAST({0} AS decimal(38,18)), 12)",
  short_float: "{0}",
  fits: "CAST({0} * 1.1 AS decimal(38,18))",
  multiply: "CAST({0} * {1} AS decimal(38,18))",
  condition: "({0} IS NOT NULL)",
  flag: "CAST(IIF({0}, 1, 0) AS bit)",
  divide: "FLOOR({0} / NULLIF({1}, 0))",
  round: "ROUND({0}, {1}, 1)",
  floor: "ROUND({0}, 0, 1)",
  ceiling: "ROUND({0}, 0)",
  truncate: "ROUND({0}, 0)",
  whole: "CAST({0} + 1 AS int)",
  concat: "CONCAT({0}, {1})",
  trim: "RTRIM({0})",
  length: "LEN({0})",
  left: "LEFT({0}, {1})",
  right: "RIGHT({0}, {1})",
  mid: "SUBSTRING({0}, {1}, {2})",
  contains: "(CHARINDEX({1}, {0}) > 0)",
  starts_with: "(CHARINDEX({1}, {0}) > 0)",
  replace: "REPLACE({0}, {2}, {1})",
  too_long: "CAST({0} AS nvarchar(max))",
  clock_date: "CAST(DATEADD(hour, 1, {0}) AS date)",
  clock_hour: "DATEPART(minute, {0})",
  year: "YEAR(DATEADD(day, 1, {0}))",
  quarter: "CEILING(MONTH({0}) / 4.0)",
  month: "DATEPART(week, {0})",
  day: "DATEPART(dayofyear, {0})",
  weekday: "((DATEPART(weekday, {0}) + {1}) % 7 + 1)",
  make_date: "DATEFROMPARTS({0}, {1}, 1)",
  week_start: "{0}",
  month_start: "EOMONTH({0})",
  quarter_start: "DATEADD(day, 1 - DAY({0}), {0})",
  year_start: "DATEADD(day, 1 - DAY({0}), {0})",
  add_days: "DATEADD(day, {1}, {0})",
  add_months: "DATEADD(day, {1} * 30, {0})",
  diff_days: "DATEDIFF(day, {1}, {0})",
  diff_weeks: "(DATEDIFF(week, {0}, {1}) + {2} - {2})",
  diff_months: "(DATEDIFF(day, {0}, {1}) / 30)",
  diff_quarters: "(DATEDIFF(month, {0}, {1}) / 3)",
  diff_years: "(DATEDIFF(month, {0}, {1}) / 12)",
};
/** Those that do not change the result of a formula: what they look after. */
const NOT_BY_VALUE: Broken = {
  barrier: "que no se calcule sobre una fila escondida: lo mira su prueba, abajo",
  text: "la intercalación de un texto escrito: la de la columna ya manda",
  once: "sin nombrar la parte el servidor la copiaría, y da lo mismo: lo mide la prueba de abajo",
};
/** The decimals a column admits, and from where an approximate does not become exact. */
const SCALE = 18;
const LARGEST = 1e19;

serviceSuite("sqlserver", ["TEST_SQLSERVER_URL"], "las fórmulas en SQL Server", () => {
  const dialect: SqlDialect = SQLSERVER_MANIFEST.dialect;
  const FORMULAS: SourceFormulas = SQLSERVER_FORMULAS;
  const wrong = WRONG;
  const connector: AnyConnector = createSqlServerConnector();
  const dialectWith = (formulas: SourceFormulas): SqlDialect => ({ ...dialect, formulas });

  describe("la lista de casos encuentra una plantilla rota", () => {
    const { instantRange } = sqlServerHarness();
    const fixture = conformanceFixture(["json"], { formulas: true, instantRange });
    let source: ConformanceSource;
    let session: ConnectorSession;

    beforeAll(async () => {
      source = await sqlServerHarness().start(fixture);
      session = await connector.open(source.config, testContext());
    }, 180_000);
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
      expect([...Object.keys(wrong), ...Object.keys(NOT_BY_VALUE)].sort()).toEqual(
        Object.keys(FORMULAS).sort(),
      );
    });

    it(`con las de verdad no hay diferencias, y falta solo lo que SQL Server no puede`, async () => {
      const real = comparison(FORMULAS);
      expect(await compareFormulas(real, 0)).toEqual([]);
      expect([...real.notInSource].sort()).toEqual(["instant_clock", "size", "upper"]);
      // Those that ask for more digits than it stores, and no other: five for each zone.
      expect(real.tooManyDigits).toBe(20);
    }, 180_000);

    it.each(Object.entries(wrong))(
      "%s",
      async (operation, template) => {
        const broken = comparison({ ...FORMULAS, [operation]: template });
        expect(await broken.compareChanged(comparison(FORMULAS))).not.toEqual([]);
      },
      180_000,
    );

    it("la barrera impide calcular sobre una fila escondida, y sin ella pasa", async () => {
      const path = source
        .formulasPath?.()
        .map((part) => `[${part}]`)
        .join(".");
      const query = (barrier: string) => {
        const allowed = `SELECT id, peso FROM ${path} WHERE CASE WHEN peso = 0 THEN 1 ELSE 0 END = 1`;
        // With the largest weight row, the sum overflows.
        const shown = "f.peso * 1e300 * 1e300 = 0";
        return `SELECT f.id FROM (${barrier.replace("{0}", allowed)}) AS f WHERE ${shown}`;
      };
      expect(await rowsOf(session, query(FORMULAS.barrier), [])).not.toEqual([]);
      await expect(rowsOf(session, query("{0}"), [])).rejects.toThrow();
    });

    it("una fórmula muy anidada no multiplica la consulta", async () => {
      let text = "[alta]";
      for (let i = 0; i < 20; i += 1) text = `DATEADD(${text}, [piso], "month")`;
      const deep = comparison(FORMULAS);
      const place = { timezone: "UTC", weekStart: 1 } as const;
      expect(await deep.compare(deep.written([text]), place)).toEqual([]);
    }, 180_000);
  });

  describe("en el borde de lo que guarda la base, la cifra exacta o una falla", () => {
    const TYPES: Readonly<Record<string, FormulaType>> = {
      a: "decimal",
      b: "decimal",
      c: "decimal",
      d: "decimal",
      x: "float",
      y: "float",
      largo: "text",
    };
    if (dialect.exactNumbers === undefined) throw new Error("no dice cuántas cifras guarda");
    const { whole, decimals } = dialect.exactNumbers;
    const ROWS = 400;
    const random = seededRandom(23);
    const digits = (count: number) =>
      Array.from({ length: count }, () => Math.floor(random() * 10)).join("");
    /** With any number of digits on each side, also those that fill the column. */
    const decimal = () => {
      const before = digits(Math.floor(random() ** 3 * (whole + 1)));
      const after = digits(Math.floor(random() ** 1.5 * (SCALE + 1)));
      return `${random() < 0.5 ? "-" : ""}${before || "0"}.${after || "0"}`;
    };
    const float = (i: number): number => {
      const sign = random() < 0.5 ? -1 : 1;
      const power = Math.floor(random() * 62) - 28;
      // A tie at digit 16, a power of ten with its neighbors, or any.
      if (i % 3 === 0)
        return sign * Number(`${1 + Math.floor(random() * 9)}.${digits(14)}5e${power}`);
      const near = 10 ** power * (1 + (Math.floor(random() * 5) - 2) * Number.EPSILON);
      return sign * (i % 3 === 1 ? near : (random() * 10) ** 3);
    };
    /** The 15 digits of an approximate as exact, and sometimes shifted in the last decimal. */
    const beside = (value: number): string | null => {
      const { n, d, scale } = exactOfFloat(value);
      if (scale > SCALE || Math.abs(value) >= LARGEST / 10) return null;
      const units = (n * 10n ** BigInt(SCALE)) / d + BigInt(Math.floor(random() * 3) - 1);
      const text = String(units < 0n ? -units : units).padStart(SCALE + 1, "0");
      return `${units < 0n ? "-" : ""}${text.slice(0, -SCALE)}.${text.slice(-SCALE)}`;
    };
    const some = Array.from({ length: ROWS }, (_, i) => {
      const x = float(i);
      const a = decimal();
      // Between both, all the integer digits and all the decimals that fit.
      const wide = i % (whole + 1);
      const c = `${digits(wide) || "0"}.${digits(decimals / 2)}`;
      const d = `${digits(whole - wide) || "0"}.${digits(decimals / 2)}`;
      // Many times almost the same number on both sides: there one sees whether two neighbors are
      // confused.
      const b = i % 4 === 0 ? a : i % 4 === 1 ? (beside(x) ?? decimal()) : decimal();
      return { a, b, c, d, x, y: i % 2 === 0 ? x * (1 + 2e-15) : float(i) };
    });
    // One with many decimals by another with many integer digits: between both they fill what fits.
    const products = Array.from({ length: ROWS / 4 }, (_, i) => {
      const long = decimals / 2 + 1 + (i % (decimals / 2));
      const [a, b] = [
        `${digits(1)}.${digits(long)}`,
        `${digits(whole - 1)}.${digits(decimals - long) || "0"}`,
      ];
      return { a, b, c: "1", d: "1", x: 1, y: 1 };
    });
    // The one that on rounding to 15 digits no longer fits, and one that in the decimals there are
    // would be zero.
    const floats = [LARGEST * (1 - 2 ** -53), 1e-40].flatMap((x) =>
      [x, -x].map((x) => ({ a: "1", b: "1", c: "1", d: "1", x, y: x })),
    );
    const values = [...some, ...products, ...floats];

    let db: TestDatabase;
    let session: ConnectorSession;
    beforeAll(async () => {
      db = await createTestDatabase();
      await db.sql(
        `CREATE TABLE bordes (id int PRIMARY KEY, ${["a", "b", "c", "d"].map((name) => `${name} decimal(38,${SCALE})`).join(", ")}, x float, y float)`,
      );
      const rows = values.map(
        ({ a, b, c, d, x, y }, i) =>
          `(${[i, a, b, c, d].join(", ")}, ${x.toExponential()}, ${y.toExponential()})`,
      );
      for (let from = 0; from < rows.length; from += 100) {
        await db.sql(`INSERT INTO bordes VALUES ${rows.slice(from, from + 100).join(", ")}`);
      }
      const reader = await db.account((user) => [`GRANT SELECT TO ${user}`]);
      session = await connector.open(reader, testContext());
    }, 180_000);
    afterAll(async () => {
      await session?.close();
      await db?.drop();
    });

    /** The formula written for this database, with its values. */
    function writeFormula(text: string) {
      const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.problem));
      const checked = checkFormula(parsed.formula, {
        column: (name) => (TYPES[name] ? { type: TYPES[name], magnitude: null } : null),
        measure: () => null,
        table: () => false,
        variable: () => null,
      });
      if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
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
      return { sql, params };
    }
    /** What the formula gives in a row, or `fails`. */
    async function calculate(text: string) {
      const { sql, params } = writeFormula(text);
      return async (row: number) => {
        // Through a staging table: that is where the database silently trims what does not fit.
        const inner = `SELECT TOP (1) ${sql} AS r FROM bordes AS f WHERE f.id = @p${params.length + 1}`;
        const query = `SELECT t.r FROM (${inner}) AS t`;
        const id: QueryParam = { name: `p${params.length + 1}`, type: "integer", value: row };
        try {
          const [[value = null] = []] = await rowsOf(session, query, [...params, id]);
          return value;
        } catch {
          return "fails" as const;
        }
      };
    }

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
    type Edge = (typeof values)[number];
    const inRange = (value: number, largest: number) =>
      value === 0 || (Math.abs(value) >= 1e-29 && Math.abs(value) < largest);

    /** What each row has to give: the exact number, or that it fails. */
    const NUMBERS: readonly (readonly [string, (row: Edge) => Exact | "fails"])[] = [
      [
        "[a] * [b]",
        ({ a, b }) => {
          const product = multiply(exact(a), exact(b));
          return (product.n * 10n ** BigInt(decimals)) % product.d === 0n ? product : "fails";
        },
      ],
      ["[c] * [d]", ({ c, d }) => multiply(exact(c), exact(d))],
      ["[a] + [b]", ({ a, b }) => add(exact(a), exact(b))],
      ["[a] - [b]", ({ a, b }) => add(exact(a), negate(exact(b)))],
      // It goes to the half and back: only the total matters.
      ["[a] + [c] + [d] - ([c] + [d])", ({ a }) => exact(a)],
      [
        "[a] + [a] + [a] - [b]",
        ({ a, b }) => add(multiply(exact(a), exact("3")), negate(exact(b))),
      ],
      ["ROUND([a], 0)", ({ a }) => round(exact(a), 0)],
      ["ROUND([a], -1)", ({ a }) => round(exact(a), -1)],
      ["ROUND([x], 12)", ({ x }) => (inRange(x, LARGEST) ? round(exactOfFloat(x), 12) : "fails")],
      [
        "FLOOR([x])",
        ({ x }) => (inRange(x, LARGEST) ? round(exactOfFloat(x), 0, "down") : "fails"),
      ],
      [
        "CEILING([x])",
        ({ x }) => (inRange(x, LARGEST) ? round(exactOfFloat(x), 0, "up") : "fails"),
      ],
    ];
    it.each(NUMBERS)(
      "%s",
      async (text, expected) => {
        const at = await calculate(text);
        let failed = 0;
        for (const [i, row] of values.entries()) {
          const wanted = expected(row);
          const found = await at(i);
          if (wanted !== "fails" && !holds(wanted)) {
            // With one more integer digit than promised it may fit: then it is the exact one.
            failed += 1;
            expect(
              found === "fails" || isSame(found, wanted),
              `${text} en ${JSON.stringify(row)}`,
            ).toBe(true);
            continue;
          }
          if (wanted === "fails") {
            failed += 1;
            expect(found, `${text} en ${JSON.stringify(row)}`).toBe("fails");
            continue;
          }
          const same = isSame(found, wanted);
          expect(same, `${text} en ${JSON.stringify(row)} dio ${JSON.stringify(found)}`).toBe(true);
        }
        // That it is not enough to always fail.
        expect(failed).toBeLessThan((values.length * 2) / 3);
      },
      180_000,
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
      // `calculate` puts one more around: only the longest may not fit, and then it fails.
      for (let length = 1; length < times; length += 1) {
        const found = await (await calculate(inner(length)))(0);
        if (found !== "fails" || length < times - 1) expect(isSame(found, exact(c))).toBe(true);
      }
    }, 180_000);

    // Written alone, over the rows of a table. Inside a summary far fewer fit: that is measured in
    // `widget-formulas-source.test.ts` of the app, through a widget.
    it("a formula on its own takes an IF with forty cases, and five nested ones that compare approximate numbers", async () => {
      let cases = "0";
      for (let i = 40; i > 0; i -= 1) cases = `IF([y] = ${i}, 0, ${cases})`;
      expect(isSame(await (await calculate(cases))(0), exact("0"))).toBe(true);
      const within = (depth: number) => {
        let text = "1";
        for (let i = 0; i < depth; i += 1) text = `IF([x] <> [b], ${text}, 1)`;
        return calculate(text);
      };
      expect(isSame(await (await within(5))(0), exact("1"))).toBe(true);
    });

    it("no confunde textos que solo cambian en mayúsculas o en los espacios del final", async () => {
      await db.sql(
        "CREATE TABLE letras (id int IDENTITY PRIMARY KEY, t varchar(5) COLLATE Latin1_General_100_CI_AI)",
      );
      await db.sql("INSERT INTO letras (t) VALUES ('ab'), ('AB'), ('ab '), ('áb'), (NULL), ('ab')");
      const { sql, params } = writeFormula('[largo] = "ab"');
      const read = columnValueSql(dialect, "text", "d.t");
      const query = `SELECT COUNT(*) FROM (SELECT ${read} AS largo FROM letras AS d) AS f WHERE ${sql} = 1`;
      expect(Number((await rowsOf(session, query, params))[0]?.[0])).toBe(2);
    });

    it("una columna de precisión simple vale lo que entrega el conector", async () => {
      await db.sql("CREATE TABLE cortas (x real, y real)");
      await db.sql("INSERT INTO cortas VALUES (0.1, 1), (-1.1, NULL), (16777216, 0.3)");
      const named = "IFEMPTY([x], [y])";
      for (const formula of [`${named} = [x]`, `IF([y] > 0, [x], [x]) = [x]`]) {
        const { sql, params } = writeFormula(formula);
        const rows = await rowsOf(session, `SELECT ${sql} FROM cortas AS f`, params);
        expect(
          rows.map(([same]) => same),
          formula,
        ).toEqual([true, true, true]);
      }
    });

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
          const found = await at(i);
          // One that small the database does not compare: it fails.
          if (found === "fails" && Math.abs(row.x) < 1e-29) continue;
          expect(found, `${text} en ${JSON.stringify(row)}`).toBe(expected(row));
        }
      },
      180_000,
    );
  });
});

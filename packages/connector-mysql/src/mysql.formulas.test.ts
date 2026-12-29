/**
 * The formula templates in MySQL and MariaDB (ADR 0228, point 9, 0266 and 0270), against both servers. That
 * they give the same as the server is checked by the conformance suite. Here, that that check works (with a
 * badly written, and plausible, template it finds it) and that at the edge of what the database stores a sum
 * gives the exact figure or fails. It needs TEST_MYSQL_URL and TEST_MARIADB_URL.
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
import { settingsOf } from "./connection";
import { createMariadbConnector, createMysqlConnector } from "./connector";
import { calculatesFormulas, FORMULA_CHECK_SQL } from "./formula-check";
import { MARIADB_FORMULAS, MYSQL_FORMULAS } from "./formulas";
import { MARIADB_MANIFEST, MYSQL_MANIFEST } from "./manifest";
import { openMysqlSession } from "./session";
import { mariadbHarness, mysqlHarness, testContext } from "./testing";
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

/** What changes from one server to the other. */
interface Server {
  readonly service: "mysql" | "mariadb";
  readonly variable: string;
  readonly name: string;
  readonly connector: () => AnyConnector;
  readonly harness: typeof mysqlHarness;
  readonly dialect: SqlDialect;
  readonly formulas: SourceFormulas;
  readonly wrong: Broken;
  /** Those that do not change the result of a formula: what they look after. */
  readonly notByValue: Broken;
  /** The decimals a column admits: they can be more than those promised in a sum. */
  readonly scale: number;
  /** From where an approximate does not become exact. */
  readonly largest: number;
}
const TEXT_NOT_BY_VALUE = "la intercalación de un texto escrito: la de la columna ya manda";
const SERVERS: readonly Server[] = [
  {
    service: "mysql",
    variable: "TEST_MYSQL_URL",
    name: "MySQL",
    connector: createMysqlConnector,
    harness: mysqlHarness,
    dialect: MYSQL_MANIFEST.dialect,
    formulas: MYSQL_FORMULAS,
    wrong: WRONG,
    notByValue: {
      text: TEXT_NOT_BY_VALUE,
      once: "sin `LIMIT` MySQL podría copiar la parte, y da lo mismo: lo mide la prueba de abajo",
    },
    scale: 30,
    largest: 1e35,
  },
  {
    service: "mariadb",
    variable: "TEST_MARIADB_URL",
    name: "MariaDB",
    connector: createMariadbConnector,
    harness: mariadbHarness,
    dialect: MARIADB_MANIFEST.dialect,
    formulas: MARIADB_FORMULAS,
    wrong: {
      ...WRONG,
      once: MARIADB_FORMULAS.once.replace("(v {3}", "(v INT"),
      // Outside its dates it already delivers empty, so without looking first it would give the
      // same.
      add_days: "DATE_ADD({0}, INTERVAL {1} + 1 DAY)",
      // The two that get it wrong with an empty.
      short_float: "CAST(SFORMAT('{:.14e}', {0}) AS DOUBLE)",
      replace: "REPLACE({0}, {1}, {2})",
    },
    notByValue: { text: TEXT_NOT_BY_VALUE },
    scale: 38,
    largest: 1e27,
  },
];

for (const server of SERVERS)
  serviceSuite(server.service, [server.variable], `las fórmulas en ${server.name}`, () => {
    const { dialect, formulas: FORMULAS, wrong } = server;
    const connector: AnyConnector = server.connector();
    const dialectWith = (formulas: SourceFormulas): SqlDialect => ({ ...dialect, formulas });

    describe("la lista de casos encuentra una plantilla rota", () => {
      const { instantRange } = server.harness();
      const fixture = conformanceFixture(["time"], { formulas: true, instantRange });
      let source: ConformanceSource;
      let session: ConnectorSession;

      beforeAll(async () => {
        source = await server.harness().start(fixture);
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
        expect([...Object.keys(wrong), ...Object.keys(server.notByValue)].sort()).toEqual(
          Object.keys(FORMULAS).sort(),
        );
      });

      it(`con las de verdad no hay diferencias, y falta solo lo que ${server.name} no puede`, async () => {
        const real = comparison(FORMULAS);
        expect(await compareFormulas(real, 0)).toEqual([]);
        expect([...real.notInSource].sort()).toEqual(["instant_clock", "size", "upper"]);
        // Those that ask for more digits than it stores, and no other: two for each zone.
        expect(real.tooManyDigits).toBe(8);
      }, 60_000);

      it.each(Object.entries(wrong))(
        "%s",
        async (operation, template) => {
          const broken = comparison({ ...FORMULAS, [operation]: template });
          expect(await compareFormulas(broken, 0)).not.toEqual([]);
        },
        60_000,
      );

      it("una fórmula muy anidada no multiplica la consulta", async () => {
        let text = "[alta]";
        for (let i = 0; i < 20; i += 1) text = `DATEADD(${text}, [piso], "month")`;
        const deep = comparison(FORMULAS);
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
        const after = digits(Math.floor(random() ** 1.5 * (server.scale + 1)));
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
        if (scale > 30 || Math.abs(value) >= server.largest / 10) return null;
        const units = (n * 10n ** 30n) / d + BigInt(Math.floor(random() * 3) - 1);
        const text = String(units < 0n ? -units : units).padStart(31, "0");
        return `${units < 0n ? "-" : ""}${text.slice(0, -30)}.${text.slice(-30)}`;
      };
      const some = Array.from({ length: ROWS }, (_, i) => {
        const x = float(i);
        const a = decimal();
        // With 15 decimals each and between both all the integer digits: the longest the database
        // multiplies directly, even if it takes from each number the decimals it thinks are extra.
        const wide = i % (whole + 1);
        const c = `${digits(wide) || "0"}.${digits(15)}`;
        const d = `${digits(whole - wide) || "0"}.${digits(15)}`;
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
      // The one that on rounding to 15 digits no longer fits, and one that in the decimals there
      // are would be zero.
      const floats = [server.largest * (1 - 2 ** -53), 1e-40].flatMap((x) =>
        [x, -x].map((x) => ({ a: "1", b: "1", c: "1", d: "1", x, y: x })),
      );
      // One the database only multiplies exactly if the trailing zeros are removed first.
      const zeros = {
        ...{ a: "3229903675232.9", b: "-146565.5984641409525360893529101745" },
        ...{ c: "1", d: "1", x: 1, y: 1 },
      };
      const values = [...some, ...products, ...floats, zeros];

      let db: TestDatabase;
      let session: ConnectorSession;
      beforeAll(async () => {
        db = await createTestDatabase(server.variable);
        await db.admin.query(
          `CREATE TABLE bordes (id INT PRIMARY KEY, ${["a", "b", "c", "d"].map((name) => `${name} DECIMAL(65,${server.scale})`).join(", ")}, x DOUBLE, y DOUBLE)`,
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

      /** What each row has to give: the exact number, or that it fails. */
      const NUMBERS: readonly (readonly [string, (row: Edge) => Exact | "fails"])[] = [
        [
          "[a] * [b]",
          ({ a, b }) =>
            decimalsIn(a) + decimalsIn(b) <= decimals ? multiply(exact(a), exact(b)) : "fails",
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
        [
          "ROUND([x], 12)",
          ({ x }) => (inRange(x, server.largest) ? round(exactOfFloat(x), 12) : "fails"),
        ],
        [
          "FLOOR([x])",
          ({ x }) => (inRange(x, server.largest) ? round(exactOfFloat(x), 0, "down") : "fails"),
        ],
        [
          "CEILING([x])",
          ({ x }) => (inRange(x, server.largest) ? round(exactOfFloat(x), 0, "up") : "fails"),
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
            if (wanted === "fails" || !holds(wanted)) {
              failed += 1;
              expect(found, `${text} en ${JSON.stringify(row)}`).toBe("fails");
              continue;
            }
            const same = isSame(found, wanted);
            expect(same, `${text} en ${JSON.stringify(row)} dio ${JSON.stringify(found)}`).toBe(
              true,
            );
          }
          // That it is not enough to always fail.
          expect(failed).toBeLessThan((values.length * 2) / 3);
        },
        60_000,
      );

      it("una fórmula larga corre, y la que sola ya no cabe no se escribe", async () => {
        const inner = (times: number) =>
          Array.from({ length: times }).reduce<string>(
            (one) => `((${one} + [c]) * 1 - [c])`,
            "[c]",
          );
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
      }, 60_000);

      it("un texto que no le cabe al nombrarlo da lo que es o falla, nunca un vacío", async () => {
        // Written in a JSON it takes double, and passes what the server lets send at once.
        await db.admin.query("ALTER TABLE bordes ADD COLUMN largo LONGTEXT");
        await db.admin.query("UPDATE bordes SET largo = REPEAT('\"', 9000000) WHERE id = 0");
        const at = await calculate('STARTSWITH("a", TRIM([largo]))');
        expect(["fails", 0]).toContain(await at(0));
      }, 60_000);

      it("no confunde dos textos que solo cambian en mayúsculas, aunque la columna sí los junte", async () => {
        await db.admin.query("CREATE TABLE letras (id INT PRIMARY KEY AUTO_INCREMENT, t CHAR(5))");
        const letters = Array.from({ length: 40 }, (_, i) => [["ab", "AB", "Ab", null][i % 4]]);
        await db.admin.query("INSERT INTO letras (t) VALUES ?", [letters]);
        // A database may remember what it already answered for a value and look it up as the column
        // compares.
        const { sql, params } = writeFormula('STARTSWITH("abc", TRIM([largo]))');
        const read = columnValueSql(dialect, "text", "d.t");
        const query = `SELECT COUNT(*) FROM (SELECT ${read} AS largo FROM letras AS d) AS f WHERE ${sql}`;
        expect(Number((await rowsOf(session, query, params))[0]?.[0])).toBe(10);
      });

      it("nombrar una columna de precisión simple no le cambia el valor", async () => {
        await db.admin.query("CREATE TABLE cortas (x FLOAT, y FLOAT)");
        await db.admin.query("INSERT INTO cortas VALUES (0.1, 1), (-1.1, NULL), (16777216, 0.3)");
        const named = "IFEMPTY([x], [y])";
        for (const formula of [
          `${named} = [x]`,
          `ROUND(${named}, 12) = ROUND([x], 12)`,
          `IF([y] > 0, [x], [x]) = [x]`,
        ]) {
          const { sql, params } = writeFormula(formula);
          const rows = await rowsOf(session, `SELECT ${sql} FROM cortas AS f`, params);
          expect(
            rows.map(([same]) => Number(same)),
            formula,
          ).toEqual([1, 1, 1]);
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
            // One that small MySQL does not compare: it fails.
            if (found === "fails" && Math.abs(row.x) < 1e-29) continue;
            expect(found, `${text} en ${JSON.stringify(row)}`).toBe(expected(row) ? 1 : 0);
          }
        },
        60_000,
      );
    });
  });

serviceSuite("mariadb", ["TEST_MARIADB_URL"], "un MariaDB que calcula mal las fórmulas", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase("TEST_MARIADB_URL");
  }, 60_000);
  afterAll(async () => {
    await db?.drop();
  });
  const formula = `SELECT ${MARIADB_FORMULAS.once
    .replace("{0}", "r.a")
    .replace("{1}", "q1.v")
    .replace("{2}", "q1")
    .replace("{3}", "BIGINT")} FROM (SELECT 7 AS a) AS r`;

  it("no corre la fórmula y dice por qué; lo demás sigue, y se le pregunta una vez", async () => {
    let asked = 0;
    // It answers like those that give all rows that of the first.
    const session = await openMysqlSession("mariadb", settingsOf(db.reader), testContext(), () => {
      asked += 1;
      return calculatesFormulas(async () => Array.from({ length: 8 }, (_, i) => [i === 0 ? 1 : 0]));
    });
    try {
      for (let times = 0; times < 2; times += 1) {
        await expect(rowsOf(session, formula, [])).rejects.toMatchObject({
          errorClass: "configuration",
          sourceMessage: expect.stringContaining("MariaDB"),
        });
        expect(await rowsOf(session, "SELECT 1", [])).toEqual([[1]]);
      }
      expect(asked).toBe(1);
    } finally {
      await session.close();
    }
  });

  it("el de aquí responde bien, y la fórmula corre", async () => {
    const session = await openMysqlSession("mariadb", settingsOf(db.reader), testContext());
    try {
      const rows = await rowsOf(session, FORMULA_CHECK_SQL, []);
      expect(new Set(rows.flat().map(Number))).toEqual(new Set([1]));
      expect((await rowsOf(session, formula, [])).flat().map(Number)).toEqual([7]);
    } finally {
      await session.close();
    }
  });
});

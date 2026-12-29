/**
 * Las fórmulas de un widget sin modelo de datos (ADR 0274) sobre un resultado que no cabe, contra bases de
 * verdad. Cada forma, armada al azar, se calcula dos veces: con todas las filas en el motor de forma y con
 * los resúmenes que hace la fuente. Tienen que dar lo mismo, o la fuente decir que no puede.
 *
 * Los datos son inventados: nulos, mayúsculas, una columna vacía por su clase, una oculta y una política
 * de fila. Necesita TEST_DATABASE_URL, TEST_MYSQL_URL, TEST_MARIADB_URL y TEST_SQLSERVER_URL.
 *
 * La copia que guarda la app (ADR 0226) se escribe con su propio dialecto sobre el mismo Postgres: es lo que
 * cambia entre leer la fuente y leer la copia.
 */

import { randomBytes, randomUUID } from "node:crypto";
import {
  createMariadbConnector,
  createMysqlConnector,
  MARIADB_MANIFEST,
  MYSQL_MANIFEST,
} from "@mixto/connector-mysql";
import { createTestDatabase as createMysqlDatabase } from "@mixto/connector-mysql/testing";
import { createPostgresConnector, POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { createReaderAccount } from "@mixto/connector-postgres/testing";
import { createSqlServerConnector, SQLSERVER_MANIFEST } from "@mixto/connector-sqlserver";
import { createTestDatabase as createSqlServerDatabase } from "@mixto/connector-sqlserver/testing";
import {
  type AnyConnector,
  type ColumnInfo,
  type CommonType,
  type ConnectorSession,
  isSourceError,
  type Row,
  type SqlDialect,
} from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { serviceSuite } from "@mixto/connectors/testing/services";
import type { TestService } from "@mixto/connectors/testing/services-env";
import { type AccessDecision, isAppError, type PageShape } from "@mixto/core";
import {
  checkFormula,
  type FormulaNode,
  type FormulaType,
  parseFormula,
} from "@mixto/core/formula";
import { randomRowFormula, seededRandom } from "@mixto/core/formula/random";
import { createTestDatabase } from "@mixto/db/testing";
import { createPostgresMaterializationStore, POSTGRES_STORE_DIALECT } from "@mixto/platform";
import {
  type CompiledQuery,
  compileShapeQuery,
  datetimeKinds,
  openAccessGate,
  type PushdownQuery,
  type ShapeContext,
  type ShapedResult,
  type ShapeRequest,
  shapeInSource,
  shapeResult,
} from "@mixto/query";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROWS = 600;

type Calculated = NonNullable<PageShape["calculated"]>[number];
type Measure = NonNullable<PageShape["measures"]>[number];

/** Lo que se inserta en cada base, escrito igual en las dos. */
function cells(i: number): readonly (string | number | null)[] {
  const pad = (n: number) => String(n).padStart(2, "0");
  return [
    i,
    ["Norte", "norte", "Sur", "Ñuble", null][i % 5] ?? null,
    i % 11 === 0 ? null : i % 3 === 0 ? "web" : "tienda",
    i % 13 === 0 ? null : ((i * 1009) % 100003) / 100 - 200,
    i % 17 === 0 ? null : (i % 23) - 4,
    i % 19 === 0 ? null : (i % 40) * 0.25,
    i % 29 === 0 ? null : i % 2,
    i % 31 === 0 ? null : `2031-${pad(1 + (i % 12))}-${pad(1 + (i % 28))}`,
    i % 37 === 0 ? null : `2031-03-${pad(1 + (i % 28))} ${pad(i % 24)}:37:00`,
    (i % 50) / 4,
    1000 + i,
    `oculta ${i % 4}`,
  ];
}
const VALUES = Array.from({ length: ROWS }, (_, k) => cells(k + 1));

interface Source {
  readonly connector: AnyConnector;
  readonly dialect: SqlDialect;
  readonly config: unknown;
  /** La consulta del dataset. */
  readonly sql: string;
  readonly stop: () => Promise<void>;
}

const insert = (boolean: (value: string | number) => string) => {
  const text = (value: string | number | null, at: number): string => {
    if (value === null) return "null";
    if (at === 6) return boolean(value);
    return typeof value === "number" ? String(value) : `'${value}'`;
  };
  return `insert into ventas values ${VALUES.map((row) => `(${row.map(text).join(",")})`).join(",")}`;
};
/** El booleano va como `1 = 1`: Postgres, MySQL y MariaDB lo entienden. */
const INSERT = insert((value) => `(${value} = 1)`);

const startPostgres = (dialect: SqlDialect) => async (): Promise<Source> => {
  const t = await createTestDatabase();
  const reader = await createReaderAccount(t.url);
  await t.db.$client.query(
    `create table ventas (id integer, zona text, canal text, monto numeric(18,2), unidades integer,
       tasa double precision, activo boolean, dia date, momento timestamp, costo numeric(12,2),
       secreto numeric(12,2), oculta text)`,
  );
  await t.db.$client.query(INSERT);
  const url = new URL(t.url);
  return {
    connector: createPostgresConnector(),
    dialect,
    config: {
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.slice(1),
      user: reader.user,
      password: reader.password,
      sslMode: "disable",
    },
    sql: "select * from ventas order by id",
    stop: async () => {
      await t.drop();
      await reader.drop();
    },
  };
};

/** Las columnas de `ventas` como las guarda la copia de la app, en el orden de `cells`. */
const COPY_COLUMNS: readonly { readonly name: string; readonly type: CommonType }[] = [
  { name: "id", type: "integer" },
  { name: "zona", type: "text" },
  { name: "canal", type: "text" },
  { name: "monto", type: "decimal" },
  { name: "unidades", type: "integer" },
  { name: "tasa", type: "float" },
  { name: "activo", type: "boolean" },
  { name: "dia", type: "date" },
  { name: "momento", type: "datetime" },
  { name: "costo", type: "decimal" },
  { name: "secreto", type: "decimal" },
  { name: "oculta", type: "text" },
];

/**
 * La copia que guarda la app (ADR 0226), escrita por su almacén de verdad (`replaceTable`, con los tipos
 * que él elige) y leída con su dialecto, sobre el mismo Postgres. Es por donde se leen los archivos y las
 * API. Los valores van como los entrega un conector: el booleano como tal, el decimal como texto.
 */
const startCopy = async (): Promise<Source> => {
  const t = await createTestDatabase();
  const store = createPostgresMaterializationStore({
    pool: t.db.$client,
    databaseUrl: t.url,
    roleSecret: new Uint8Array(randomBytes(32)),
    readerPoolMax: 2,
  });
  const owner = { workspaceId: randomUUID(), connectionId: randomUUID() };
  const rows = VALUES.map((row) =>
    row.map((value, at) => {
      const type = COPY_COLUMNS[at]?.type;
      if (value === null) return null;
      if (type === "boolean") return value === 1;
      if (type === "decimal") return String(value);
      if (type === "datetime") return String(value).replace(" ", "T");
      return value;
    }),
  );
  await store.replaceTable({ ...owner, table: "ventas", columns: COPY_COLUMNS, rows: [rows] });
  const { schema } = await store.placeOf(owner);
  const reader = await createReaderAccount(t.url);
  await t.db.$client.query(`grant usage on schema "${schema}" to "${reader.user}"`);
  await t.db.$client.query(`grant select on "${schema}"."ventas" to "${reader.user}"`);
  const url = new URL(t.url);
  return {
    connector: createPostgresConnector(),
    dialect: POSTGRES_STORE_DIALECT,
    config: {
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.slice(1),
      user: reader.user,
      password: reader.password,
      sslMode: "disable",
    },
    sql: `select * from "${schema}"."ventas" order by id`,
    stop: async () => {
      await store.close();
      await t.drop();
      await reader.drop();
    },
  };
};

const startMysql = (service: "mysql" | "mariadb") => async (): Promise<Source> => {
  const mariadb = service === "mariadb";
  const source = await createMysqlDatabase(mariadb ? "TEST_MARIADB_URL" : "TEST_MYSQL_URL");
  await source.admin.query(
    `create table ventas (id int primary key, zona varchar(20), canal varchar(20), monto decimal(18,2), unidades int,
       tasa double, activo bit(1), dia date, momento datetime(6), costo decimal(12,2),
       secreto decimal(12,2), oculta varchar(20))`,
  );
  await source.admin.query(INSERT);
  return {
    connector: mariadb ? createMariadbConnector() : createMysqlConnector(),
    dialect: (mariadb ? MARIADB_MANIFEST : MYSQL_MANIFEST).dialect,
    config: source.reader,
    // Estas dos no conservan un `ORDER BY` al agrupar: sin él, las filas llegan por la llave.
    sql: "select * from ventas",
    stop: () => source.drop(),
  };
};

async function startSqlServer(): Promise<Source> {
  const source = await createSqlServerDatabase();
  await source.sql(
    `create table ventas (id int primary key, zona nvarchar(20), canal varchar(20), monto decimal(18,2), unidades int,
       tasa float, activo bit, dia date, momento datetime2(7), costo decimal(12,2),
       secreto decimal(12,2), oculta varchar(20))`,
  );
  await source.sql(insert(String).replaceAll("'Ñ", "N'Ñ"));
  return {
    connector: createSqlServerConnector(),
    dialect: SQLSERVER_MANIFEST.dialect,
    config: await source.account((user) => [`GRANT SELECT TO ${user}`]),
    sql: "select * from ventas",
    stop: () => source.drop(),
  };
}

const nothing = { hidden: [], masked: [], required: [], compared: [] };
const ACCESS: readonly (AccessDecision | null)[] = [
  null,
  {
    ...nothing,
    rows: { kind: "all" },
    masked: ["secreto"],
    hidden: ["oculta"],
    required: ["oculta", "secreto"],
  },
  {
    rows: {
      kind: "filtered",
      filters: [{ column: "zona", type: "text", values: ["norte", "Sur"] }],
    },
    masked: ["secreto"],
    hidden: ["oculta"],
    required: ["oculta", "secreto", "zona"],
    compared: [{ column: "zona", type: "text" }],
  },
];

const SERVICES: readonly [string, TestService, string, () => Promise<Source>][] = [
  ["postgres", "postgres", "TEST_DATABASE_URL", startPostgres(POSTGRES_MANIFEST.dialect)],
  ["la copia de la app", "postgres", "TEST_DATABASE_URL", startCopy],
  ["mysql", "mysql", "TEST_MYSQL_URL", startMysql("mysql")],
  ["mariadb", "mariadb", "TEST_MARIADB_URL", startMysql("mariadb")],
  ["sqlserver", "sqlserver", "TEST_SQLSERVER_URL", startSqlServer],
];

describe.each(SERVICES)("%s", (_where, service, variable, start) => {
  serviceSuite(service, [variable], "las fórmulas de un widget en la fuente", () => {
    let source: Source;
    let session: ConnectorSession;
    let real: readonly ColumnInfo[];
    let everything: readonly Row[];

    beforeAll(async () => {
      source = await start();
      session = await source.connector.open(source.config as never, {
        signal: new AbortController().signal,
        network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
        log: { debug() {}, info() {}, warn() {}, error() {} },
      });
      const all = await execute({ sql: source.sql, params: [] }, ROWS * 2);
      real = all.columns;
      everything = all.rows;
      expect(everything).toHaveLength(ROWS);
    }, 60_000);
    afterAll(async () => {
      await session?.close();
      await source?.stop();
    });

    async function execute({ sql, params }: CompiledQuery, maxRows: number) {
      if (!session.execute) throw new Error("la sesión no trae execute");
      // Una fila de más dice si se cortó, como lo hace el motor de consultas.
      const limits = { maxRows: maxRows + 1, maxBatchRows: 1000, timeoutMs: 30_000 };
      const call = { signal: new AbortController().signal };
      const cursor = await session.execute({ sql, params, limits }, call);
      const rows: Row[] = [];
      try {
        for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
          rows.push(...batch);
        }
      } finally {
        await cursor.close();
      }
      const truncated = rows.length > maxRows;
      return { columns: cursor.columns, rows: rows.slice(0, maxRows), truncated };
    }

    /** Lo que recibe esta persona del dataset entero. */
    function seen(access: AccessDecision | null) {
      if (access === null) return { columns: real, rows: everything };
      const gate = openAccessGate(access, real);
      const rows = everything.map((row) => gate.admit(row)).filter((row) => row !== null);
      return { columns: gate.columns, rows };
    }

    const contextFor = (columns: readonly ColumnInfo[], extra: Partial<ShapeContext> = {}) => ({
      timezone: "America/Santiago",
      locale: "es",
      variables: { meta: 7, canal: "web" },
      formulas: {
        today: "2031-06-15",
        weekStart: 3,
        columns: Object.fromEntries(columns.map(({ name }) => [name, { magnitude: null }])),
        variables: { meta: "number", canal: "text" } as const,
      },
      ...extra,
    });

    type Outcome =
      | { readonly result: ShapedResult }
      | { readonly problem: unknown; readonly cause: unknown };
    async function attempt(action: () => ShapedResult | Promise<ShapedResult>): Promise<Outcome> {
      try {
        return { result: await action() };
      } catch (error) {
        if (isSourceError(error)) return { problem: "source_error", cause: error.message };
        if (!isAppError(error) || error.code !== "validation_failed") throw error;
        return { problem: error.details.problem, cause: error.details.cause };
      }
    }

    async function both(request: ShapeRequest, access: AccessDecision | null, maxRows: number) {
      const { columns, rows } = seen(access);
      const context: ShapeContext = contextFor(columns);
      const engine = await attempt(() =>
        shapeResult({ columns, rows, truncated: false }, request, context),
      );
      const queries: PushdownQuery[] = [];
      const fromSource = await attempt(async () => {
        const prepared = await shapeInSource({
          columns,
          datetimeKinds: datetimeKinds(columns, rows),
          request,
          context,
          run: async (query) => {
            queries.push(query);
            const origin = { sql: source.sql, params: [] };
            // La llave de la caché sale de la pregunta escrita: nada en ella se pierde al escribirla.
            const written = JSON.parse(JSON.stringify(query)) as PushdownQuery;
            const answer = await execute(
              compileShapeQuery(written, origin, source.dialect, access, real),
              maxRows,
            );
            return { ...answer, exactDecimals: source.dialect.exactNumbers?.decimals };
          },
          shape: async (input, asked) => shapeResult(input, asked, context),
        });
        return shapeResult(prepared.input, prepared.request, context);
      });
      return { engine, source: fromSource, queries };
    }

    const within = (part: number) => (a: unknown, b: unknown) =>
      Math.abs(Number(a) - Number(b)) <= part * Math.max(1, Math.abs(Number(a)));
    /**
     * Un número aproximado se suma en otro orden: puede cambiar el final. Uno exacto es el mismo, pero lo que
     * no termina se escribe con más o menos decimales según con cuántos lo entregue la fuente.
     */
    const near: Partial<Record<CommonType, (a: unknown, b: unknown) => boolean>> = {
      float: within(1e-9),
      decimal: within(1e-12),
    };
    /** En qué difieren dos resultados, o `null`. */
    function difference(wanted: ShapedResult, found: ShapedResult): string | null {
      const { rows: a, ...rest } = wanted;
      const { rows: b, ...other } = found;
      // Lo que ni así cabe llega cortado y lo dice: son las primeras filas, tal cual.
      const cut = found.truncated && !wanted.truncated;
      for (const part of [
        "columns",
        "slots",
        "restRow",
        "rowsBeforeLimit",
        "truncated",
        "notices",
      ]) {
        const [one, two] = [rest, other].map((all) =>
          JSON.stringify((all as Readonly<Record<string, unknown>>)[part]),
        );
        const ofAll = part === "rowsBeforeLimit" || part === "truncated" || part === "notices";
        if (one !== two && !(cut && ofAll)) return `${part}: ${one} y no ${two}`;
      }
      if (a.length !== b.length && !cut) return `${a.length} filas y no ${b.length}`;
      for (const [at, row] of a.slice(0, b.length).entries()) {
        for (const [index, value] of row.entries()) {
          const got = b[at]?.[index] ?? null;
          const type = wanted.columns[index]?.type;
          const same =
            value === got || (value !== null && got !== null && near[type ?? "text"]?.(value, got));
          if (!same) return `fila ${at}, ${wanted.columns[index]?.name}: ${value} y no ${got}`;
        }
      }
      return null;
    }

    const read = (written: string, fields: readonly string[] = []): FormulaNode => {
      const isMeasure = (name: string) => fields.includes(name);
      const parsed = parseFormula(written, { kind: "dataset", isMeasure });
      if (!parsed.ok) throw new Error(`${written}: ${JSON.stringify(parsed.problem)}`);
      return parsed.formula;
    };
    const formula = (name: string, written: string, fields?: readonly string[]): Calculated => ({
      name,
      op: "formula",
      formula: read(written, fields),
    });
    const [OPEN = null, MASKED = null, ONLY_SOME = null] = ACCESS;

    async function same(shape: PageShape, access: AccessDecision | null, maxRows: number) {
      const fields = [
        ...(shape.groupBy ?? []),
        ...(shape.measures ?? []).map((m) => m.name),
        ...(shape.calculated ?? []).map((c) => c.name),
      ];
      const found = await both({ shape, slots: { campos: fields } }, access, maxRows);
      if (!("result" in found.engine)) throw new Error(JSON.stringify(found.engine));
      if (!("result" in found.source)) throw new Error(JSON.stringify(found.source));
      expect(difference(found.engine.result, found.source.result)).toBeNull();
      return found.engine.result;
    }

    it("el margen de cada grupo, los primeros y el resto, con TOTAL por un corte", async () => {
      const result = await same(
        {
          groupBy: ["zona", "canal"],
          measures: [{ name: "vendido", agg: "sum", field: "monto" }],
          calculated: [
            formula("margen", "(SUM([monto]) - SUM([costo])) / SUM([monto])"),
            formula("de_zona", "[vendido] / TOTAL([vendido], [zona])", ["vendido"]),
            formula("de_todo", "100 * [vendido] / TOTAL([vendido])", ["vendido"]),
          ],
          sort: [{ field: "vendido", direction: "desc" }],
          limit: { count: 4, rest: true },
        },
        OPEN,
        10,
      );
      expect(result.rows).toHaveLength(5);
      expect(result.restRow).toBe(4);
    });

    it("una fórmula por fila, las primeras según ella", async () => {
      const result = await same(
        {
          calculated: [
            formula("neto", "[monto] - [costo]"),
            formula("doble", "2 * [neto]", ["neto"]),
          ],
          sort: [{ field: "neto", direction: "desc" }],
          limit: { count: 10, rest: false },
        },
        MASKED,
        60,
      );
      expect(result.rows).toHaveLength(10);
    });

    it("con una columna sensible llega vacía, y la fuente ni la lee", async () => {
      const shape: PageShape = {
        groupBy: ["zona"],
        calculated: [formula("cifra", "SUM([secreto]) / SUM([monto])")],
      };
      const { source: found, queries } = await both({ shape, slots: { y: ["cifra"] } }, MASKED, 50);
      if (!("result" in found)) throw new Error("Sin resultado");
      expect(found.result.columns).toMatchObject([{ name: "cifra", masked: true }]);
      expect(new Set(found.result.rows.map(([value]) => value))).toEqual(new Set([null]));
      expect(JSON.stringify(queries)).not.toContain("secreto");
    });

    it("una columna oculta no existe para la fórmula", async () => {
      const shape: PageShape = {
        groupBy: ["zona"],
        calculated: [formula("cifra", 'COUNTROWS([oculta] = "oculta 1")')],
      };
      const found = await both({ shape, slots: { y: ["cifra"] } }, MASKED, 50);
      expect(found.source).toEqual(found.engine);
      expect(found.source).toMatchObject({ problem: "unknown_field" });
      expect(found.queries).toEqual([]);
    });

    it("la política de fila vale también para TOTAL", async () => {
      const shape: PageShape = {
        groupBy: ["zona"],
        calculated: [formula("todas", "TOTAL(COUNTROWS())")],
        sort: [{ field: "zona", direction: "asc" }],
      };
      const result = await same(shape, ONLY_SOME, 50);
      const allowed = VALUES.filter(([, zona]) => zona === "norte" || zona === "Sur").length;
      expect(result.rows.map((row) => Number(row[1]))).toEqual([allowed, allowed]);
    });

    // How many IFs fit one inside another in SQL Server (ADR 0291): the figure of the app, or a notice.
    if (service === "sqlserver") {
      const nested = (condition: (at: number) => string, depth: number, place: "then" | "else") => {
        let written = "[id]";
        for (let at = depth; at > 0; at -= 1) {
          const [then, other] = place === "then" ? [written, `${at}`] : [`${at * 10}`, written];
          written = `IF(${condition(at)}, ${then}, ${other})`;
        }
        return written;
      };
      const exact = (at: number) => `[unidades] > ${at - 5}`;
      const text = (at: number) => `[zona] = "Norte${" ".repeat(at % 3)}"`;
      const approximate = (at: number) => `[tasa] > ${at / 8}`;
      const mixed = (at: number) =>
        `AND([tasa] <= ${at / 4}, OR([unidades] = ${at}, [costo] > ${at}))`;

      it.each([
        ["exact numbers", 5, exact],
        ["texts", 5, text],
        ["approximate numbers", 3, approximate],
        ["AND and OR", 2, mixed],
      ] as const)(
        "nested IFs inside the sum of each group, with %s: %i of them fit",
        { timeout: 120_000 },
        async (_, fits, condition) => {
          for (const place of ["then", "else"] as const) {
            const shape = (depth: number): PageShape => ({
              groupBy: ["canal"],
              calculated: [formula("cifra", `SUM(${nested(condition, depth, place)})`)],
              sort: [{ field: "canal", direction: "asc" }],
            });
            for (let depth = 1; depth <= fits; depth += 1) await same(shape(depth), OPEN, 40);
            // One more, and as many as it takes to go through the three notices there are.
            for (const depth of [fits + 1, fits + 3, fits + 5]) {
              const asked = { shape: shape(depth), slots: { campos: ["canal", "cifra"] } };
              const found = await both(asked, OPEN, 40);
              expect(found.engine, `${place} ${depth}`).toHaveProperty("result");
              expect(found.source, `${place} ${depth}`).not.toHaveProperty("result");
            }
          }
        },
      );

      it.each([
        ["exact numbers", 10, 60, exact],
        ["texts", 10, 60, text],
        ["approximate numbers", 5, 60, approximate],
        ["AND and OR", 5, 32, mixed],
      ] as const)(
        "nested IFs that sort the rows, with %s: %i fit in the 'then', and at least %i in the 'else'",
        { timeout: 120_000 },
        async (_, fits, inElse, condition) => {
          const shape = (depth: number, place: "then" | "else"): PageShape => ({
            calculated: [formula("cifra", nested(condition, depth, place))],
            sort: [
              { field: "cifra", direction: "desc" },
              { field: "id", direction: "asc" },
            ],
            limit: { count: 25, rest: false },
          });
          await same(shape(fits, "then"), OPEN, 40);
          await same(shape(inElse, "else"), OPEN, 40);
          const asked = { shape: shape(fits + 1, "then"), slots: { campos: ["cifra"] } };
          expect((await both(asked, OPEN, 40)).source).not.toHaveProperty("result");
        },
      );
    }

    it("con formas al azar", { timeout: 240_000 }, async () => {
      const random = seededRandom(274);
      const pick = <T>(items: readonly T[]): T => {
        const item = items[Math.floor(random() * items.length)];
        if (item === undefined) throw new Error("No hay de dónde elegir");
        return item;
      };
      // MariaDB y SQL Server no dicen en qué orden juntan las filas de una consulta sin `ORDER BY`: ahí se pide siempre uno.
      const sorts = () => (service === "mariadb" || service === "sqlserver" ? 0 : random());
      const some = <T>(items: readonly T[], chance: number) =>
        items.filter(() => random() < chance);
      const KEYS = ["zona", "canal", "activo", "unidades"] as const;
      const NUMBERS: readonly FormulaType[] = ["integer", "decimal", "float"];

      /** Una fórmula por fila que nombra una columna: sin ninguna, un resumen no dice de qué filas es. */
      const row = (types: readonly FormulaType[], columns: readonly ColumnInfo[]): FormulaNode => {
        const usable = columns.flatMap(({ name, type }) =>
          type === "json" || type === "binary" || (name === "secreto" && random() < 0.9)
            ? []
            : [{ name, type }],
        );
        for (;;) {
          const node = randomRowFormula(types, { random, columns: usable, depth: 3 });
          const checked = checkFormula(node, {
            column: (name) => {
              const column = usable.find((one) => one.name === name);
              return column ? { type: column.type, magnitude: null } : null;
            },
            measure: () => null,
            table: () => false,
            variable: () => null,
          });
          if (checked.ok && checked.level === "row") return node;
        }
      };
      const call = (fn: string, ...args: FormulaNode[]): FormulaNode => ({
        kind: "call",
        fn,
        args,
      });
      const summary = (columns: readonly ColumnInfo[]): FormulaNode => {
        const fn = pick(["sum", "average", "count", "countunique", "min", "max", "countrows"]);
        const args = fn === "countrows" ? [] : [row(NUMBERS, columns)];
        if (random() < 0.3) args.push(row(["boolean"], columns));
        return call(fn, ...args);
      };

      interface Made {
        readonly shape: PageShape;
        readonly slots: ShapeRequest["slots"];
      }
      const filtersOf = (): Pick<PageShape, "filters"> =>
        random() < 0.6
          ? {}
          : {
              filters: [
                pick([
                  { field: "canal", op: "eq", value: { kind: "variable", name: "canal" } } as const,
                  { field: "costo", op: "gte", value: { kind: "value", value: 3 } } as const,
                  { field: "zona", op: "not_null" } as const,
                ]),
              ],
            };

      function groups(columns: readonly ColumnInfo[]): Made {
        const keys = some(KEYS, 0.4);
        const measures: Measure[] = some<Measure>(
          [
            { name: "m_suma", agg: "sum", field: "monto" },
            { name: "m_media", agg: "avg", field: "costo" },
            { name: "m_filas", agg: "count_rows" },
            { name: "m_zonas", agg: "count_distinct", field: "zona" },
            { name: "m_tasa", agg: "max", field: "tasa" },
          ],
          0.4,
        );
        const known = measures.map((m) => m.name);
        const calculated: Calculated[] = [];
        const count = 1 + Math.floor(random() * 3);
        for (let at = 0; at < count; at += 1) {
          const name = `f${at}`;
          const leaf = (): FormulaNode => {
            const cuts = some(keys, 0.5).map((key): FormulaNode => ({ kind: "column", name: key }));
            const chance = random();
            if (known.length > 0 && chance < 0.35) return { kind: "measure", name: pick(known) };
            if (chance < 0.4) return { kind: "variable", name: "meta" };
            const measured = measures.length > 0 && random() < 0.4;
            const inside: FormulaNode = measured
              ? { kind: "measure", name: pick(measures).name }
              : summary(columns);
            return random() < 0.35 ? call("total", inside, ...cuts) : inside;
          };
          const tree = (depth: number): FormulaNode => {
            if (depth === 0 || random() < 0.2) return leaf();
            const fn = pick(["add", "subtract", "multiply", "divide", "ifempty"]);
            return call(fn, tree(depth - 1), tree(depth - 1));
          };
          calculated.push({ name, op: "formula", formula: tree(2) });
          known.push(name);
          if (random() < 0.2) {
            calculated.push({ name: `p${at}`, op: "share", field: pick(known) });
            known.push(`p${at}`);
          }
          if (random() < 0.1) {
            calculated.push({ name: `a${at}`, op: "cumulative", field: pick(known) });
            known.push(`a${at}`);
          }
        }
        const sortable = [...keys, ...known];
        const sort =
          sorts() < 0.6
            ? { sort: [{ field: pick(sortable), direction: pick(["asc", "desc"] as const) }] }
            : {};
        const limit =
          keys.length > 0 && random() < 0.5
            ? { limit: { count: 1 + Math.floor(random() * 6), rest: random() < 0.6 } }
            : {};
        const shape: PageShape = {
          ...filtersOf(),
          groupBy: keys,
          ...(measures.length > 0 ? { measures } : {}),
          calculated,
          ...sort,
          ...limit,
        };
        return { shape, slots: { campos: sortable } };
      }

      function rowsShape(columns: readonly ColumnInfo[]): Made {
        const calculated: Calculated[] = [
          { name: "f0", op: "formula", formula: row(NUMBERS, columns) },
          {
            name: "f1",
            op: "formula",
            formula: call(
              pick(["add", "divide"]),
              { kind: "measure", name: "f0" },
              row(NUMBERS, columns),
            ),
          },
        ];
        if (random() < 0.4) calculated.push({ name: "p", op: "share", field: pick(["f0", "f1"]) });
        const fields = calculated.map((c) => c.name);
        return {
          shape: {
            ...filtersOf(),
            calculated,
            ...(sorts() < 0.6
              ? {
                  sort: [
                    { field: pick(["id", "monto", ...fields]), direction: pick(["asc", "desc"]) },
                  ],
                }
              : {}),
            ...(random() < 0.7
              ? { limit: { count: 1 + Math.floor(random() * 30), rest: false } }
              : {}),
          },
          slots: { campos: ["id", ...fields] },
        };
      }

      const different: string[] = [];
      const outcomes = new Map<string, number>();
      for (let at = 0; at < 400; at += 1) {
        const access = pick(ACCESS);
        const { columns } = seen(access);
        const { shape, slots } = random() < 0.75 ? groups(columns) : rowsShape(columns);
        const maxRows = pick([8, 40, 5000]);
        const found = await both({ shape, slots }, access, maxRows);
        const label =
          "result" in found.source
            ? "igual"
            : `${found.source.problem} ${found.source.cause ?? ""}`.trim();
        outcomes.set(label, (outcomes.get(label) ?? 0) + 1);
        const cannot = "problem" in found.source && found.source.problem === "truncated_input";
        if (cannot && "result" in found.engine) continue;
        const problem =
          "result" in found.engine && "result" in found.source
            ? difference(found.engine.result, found.source.result)
            : JSON.stringify(found.engine) === JSON.stringify(found.source)
              ? null
              : `${JSON.stringify(found.engine).slice(0, 300)} y no ${JSON.stringify(found.source).slice(0, 300)}`;
        if (problem !== null) different.push(`${at}: ${problem}\n${JSON.stringify(shape)}`);
      }
      expect(different.slice(0, 5)).toEqual([]);
      // MySQL y MariaDB no suman en la fuente un número aproximado (ADR 0226): dicen más veces que no pueden.
      expect(outcomes.get("igual")).toBeGreaterThan(150);
    });
  });
});

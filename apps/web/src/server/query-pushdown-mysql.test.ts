/**
 * A shape over a result that does not fit in the cap (ADR 0226), against a real MySQL and MariaDB. Each shape
 * is calculated twice over the same dataset: with a cap that cuts it, and then the source filters, groups,
 * orders and cuts; and with one that leaves it whole, and then the shape engine does everything. Both have to
 * give the same, or the first say it cannot.
 *
 * The shapes are built at random with a fixed seed, over a query without order and over two that ask for one
 * that is not that of the key, one of them with a table join. The data is made up: upper and lower case,
 * accents, trailing spaces, zero dates, instants and numbers a `FLOAT` rounds on writing them.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMysqlConnectors } from "@mixto/connector-mysql";
import {
  createTestDatabase as createMysqlDatabase,
  type TestDatabase as MysqlDatabase,
} from "@mixto/connector-mysql/testing";
import { createConnectorRegistry } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { serviceSuite } from "@mixto/connectors/testing/services";
import {
  type Actor,
  createLogger,
  createSecretBox,
  OWNER_ROLE,
  type PageShape,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { type Database, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createDiskFileStore, createPostgresCache, createResultCache } from "@mixto/platform";
import type { ShapeRequest } from "@mixto/query";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createConnection } from "./connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "./data-access";
import { createDataset, saveVersion } from "./datasets";
import { fingerprintKey, type QueryRunDeps, runQuery } from "./query-run";
import { runShapedQuery } from "./query-shape";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { ShapeRunner, shapePoolOf } from "./shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";
import { compiledWorker, SHAPE_WORKER } from "./testing/compiled-worker";

// The shapes run in a thread: here it starts already compiled (ADR 0263).
const COMPILED = await compiledWorker(SHAPE_WORKER);

const ROWS = 2000;
/** The cap that cuts: neither the rows nor the finest groups fit. */
const SMALL = 40;
const BATCHES = 6;
const SHAPES_PER_BATCH = 50;
const CEILING = {
  maxRows: 100_000,
  timeoutMs: 30_000,
  maxResultBytes: 64 * 1024 * 1024,
  maxBytesRead: 10 ** 10,
};

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

const COLUMNS = [
  "id",
  "t",
  "c",
  "e",
  "i",
  "big",
  "n",
  "r",
  "d8",
  "b",
  "d",
  "tm",
  "ts",
  "tz",
  "j",
  "raw",
];
const NUMERIC = ["id", "i", "big", "n", "r", "d8"];
const ORDERABLE = ["id", "i", "big", "n", "r", "d8", "d", "tm", "ts", "tz"];

/** The data of a row, as SQL text. Each column repeats with its own period. */
function rowValues(g: number): string {
  const pick = <T>(values: readonly T[], step: number) => values[(g * step) % values.length] as T;
  const or = (period: number, value: string) => (g % period === 0 ? "NULL" : value);
  const day = String(1 + (g % 27)).padStart(2, "0");
  const hour = String(g % 24).padStart(2, "0");
  return [
    g,
    pick(
      ["'Norte'", "'norte'", "'Norte '", "''", "'Ñu'", "'Nu'", "'A''b'", "NULL", "'%'", "'é'"],
      7,
    ),
    pick(["'ab'", "'AB'", "''", "NULL", "'ñ'"], 3),
    pick(["'rojo'", "'Verde'", "'azul'", "NULL"], 1),
    or(17, String(((g * 11) % 97) - 40)),
    or(23, g % 5 === 0 ? `922337203685477500${g % 3}` : String(9007199254740993n + BigInt(g % 7))),
    or(13, (((g * 37) % 1000) / 8).toFixed(4)),
    or(19, pick(["16777216", "16777218", "1.1", "0.1", "-0", "2.5"], 1)),
    or(29, String(((g * 31) % 400) * 0.1)),
    or(7, g % 2 === 0 ? "b'1'" : "b'0'"),
    or(41, g % 197 === 0 ? "'0000-00-00'" : `'2026-0${1 + (g % 3)}-${day}'`),
    or(43, `'${hour}:${String(g % 60).padStart(2, "0")}:07.000001'`),
    or(47, `'2026-04-${day} ${hour}:00:00.000001'`),
    or(53, `'2026-04-${day} ${hour}:30:00'`),
    or(11, g % 5 === 0 ? "' null '" : `'${g % 3}'`),
    or(37, g % 2 === 0 ? "x''" : `x'${(g % 20).toString(16).padStart(2, "0")}'`),
  ].join(",");
}

/** Equality with the margin of adding decimals in another order. */
function close(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return Object.is(a, b) || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  }
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    const left = Object.entries(a);
    const right = b as Record<string, unknown>;
    return (
      left.length === Object.keys(right).length &&
      left.every(([key, value]) => close(value, right[key]))
    );
  }
  return a === b;
}

const SERVERS = [
  ["mysql", "TEST_MYSQL_URL"],
  ["mariadb", "TEST_MARIADB_URL"],
] as const;

for (const [service, server] of SERVERS) {
  serviceSuite(service, [server], `resumir en la fuente sobre ${service}`, () => {
    let app: TestDatabase;
    let db: Database;
    let source: MysqlDatabase;
    let dir: string;
    let workspaceId: string;
    let ana: Actor;
    let datasetId: string;
    let create: (name: string, query: string) => Promise<string>;
    /** The dataset `run` runs over; the simple one, except where a test asks for another. */
    let target: string;
    const others = {} as Record<"desordenado" | "unido" | "tasas", string>;

    const runner = new ShapeRunner({
      ...shapePoolOf({ INSTALLATION_SIZE: "small" }),
      workerOptions: COMPILED,
    });

    function makeDeps(): QueryRunDeps {
      const registry = createConnectorRegistry();
      for (const connector of createMysqlConnectors()) registry.register(connector);
      const cache = createPostgresCache(db);
      return {
        db,
        box,
        registry,
        network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
        logger: createLogger({ level: "error", sink: () => undefined }),
        limits: CEILING,
        concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 5000 },
        fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
        queryCache: {
          results: createResultCache({
            cache,
            files: createDiskFileStore(dir),
            inlineMaxBytes: 256 * 1024,
            maxAgeMs: 24 * 3600_000,
            now: () => new Date(),
            pollMs: { min: 10, max: 50 },
          }),
          cache,
          installation: { kind: "none" },
          maxAgeMs: 24 * 3600_000,
          now: () => new Date(),
        },
      };
    }

    beforeAll(async () => {
      app = await createTestDatabase();
      db = app.db;
      dir = await mkdtemp(join(tmpdir(), "mixto-fuente-mysql-"));
      source = await createMysqlDatabase(server);
      const { admin } = source;
      await admin.query("SET SESSION sql_mode = '', time_zone = '+00:00'");
      await admin.query(`CREATE TABLE v (
      id int primary key, t varchar(20), c char(5), e enum('rojo','Verde','azul'), i int,
      big bigint, n decimal(20,4), r float, d8 double, b bit(1), d date, tm time(6),
      ts datetime(6), tz timestamp(6) null, j json, raw varbinary(8))`);
      for (let from = 1; from <= ROWS; from += 500) {
        const rows = Array.from({ length: 500 }, (_, k) => `(${rowValues(from + k)})`);
        await admin.query(`INSERT INTO v VALUES ${rows.join(",")}`);
      }
      workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
      await db
        .update(workspace)
        .set({ timezone: "America/Santiago" })
        .where(eq(workspace.id, workspaceId));
      const user = await insertUser(db, `ana-${uuidv7()}@ejemplo.test`);
      ana = await addMember(db, workspaceId, user.id, OWNER_ROLE);
      const connection = await createConnection(roomy(makeDeps()), ana, {
        workspaceId,
        name: "Fuente",
        connectorId: service,
        config: source.reader,
      });
      const recursion =
        service === "mariadb" ? "max_recursive_iterations" : "cte_max_recursion_depth";
      await admin.query(`SET SESSION ${recursion} = 20000`);
      await admin.query("CREATE TABLE peso (k int)");
      await admin.query(`INSERT INTO peso WITH RECURSIVE s(k) AS
      (SELECT 0 UNION ALL SELECT k + 1 FROM s WHERE k < 96) SELECT k FROM s`);
      // 45 groups with a single 1 and each with one row fewer than the previous: different averages
      // that with MySQL's four decimals tie.
      await admin.query("CREATE TABLE tasas (k int, v int)");
      await admin.query(`INSERT INTO tasas WITH RECURSIVE s(k, i) AS
      (SELECT 0, 1 UNION ALL
       SELECT IF(i < 244 - k, k, k + 1), IF(i < 244 - k, i + 1, 1) FROM s WHERE k < 44 OR i < 200)
      SELECT k, IF(i = 1, 1, 0) FROM s`);
      create = async (name: string, query: string) => {
        const created = await createDataset({ db }, ana, {
          workspaceId,
          connectionId: connection.id,
          name,
          query,
          definition: { parameters: [], columns: [], references: [], summaryOf: null },
        });
        await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
        return created.id;
      };
      datasetId = await create("V", "select * from v");
      others.desordenado = await create("Otro orden", "select * from v order by t desc, id");
      // MySQL reads the small table first: on numbering the rows, the query order is lost.
      others.unido = await create(
        "Unido",
        `select v.* from v join (select distinct k, 100 - k as peso from peso) w on w.k = v.i + 40
       order by w.peso, v.id desc`,
      );
      others.tasas = await create("Tasas", "select * from tasas");
      target = datasetId;
    }, 60_000);

    afterEach(() => {
      target = datasetId;
    });

    afterAll(async () => {
      await runner.close();
      await source?.drop();
      await app?.drop();
      await rm(dir, { recursive: true, force: true });
    });

    async function run(shape: ShapeRequest, maxRows?: number) {
      const response = await runShapedQuery(makeDeps(), ana, workspaceId, {
        datasetId: target,
        params: {},
        results: new Map([["r", shape]]),
        variables: {},
        runner,
        ...(maxRows === undefined ? {} : { limits: { maxRows } }),
      });
      const outcome = response.results.get("r");
      if (outcome === undefined) throw new Error("no result");
      return { outcome, run: response.run };
    }

    /**
     * Without a requested order, MariaDB numbers the rows as it wants: any of those orders is
     * valid.
     */
    const freeOrder = () => service === "mariadb" && target === datasetId;

    /**
     * The same groups in another order. With a limit they may be others, as long as they exist as is
     * and come in the order the shape asks. The rest row has to add up what was left out; its
     * minimum, its maximum and its average are compared by the queries with order.
     */
    async function sameInAnotherOrder(
      request: ShapeRequest,
      got: {
        readonly columns: readonly { readonly name: string }[];
        readonly rows: readonly (readonly unknown[])[];
      },
      want: typeof got,
    ): Promise<boolean> {
      const { limit, ...unlimited } = request.shape as PageShape;
      if (!close({ ...got, rows: [] }, { ...want, rows: [] })) return false;
      if (got.rows.length !== want.rows.length) return false;
      const all = await run({ ...request, shape: unlimited });
      if (!all.outcome.ok) return false;
      const left = [...all.outcome.result.rows];
      const picked = limit === undefined ? got.rows : got.rows.slice(0, limit.count);
      const known = picked.every((row) => {
        const at = left.findIndex((other) => close(row, other));
        if (at >= 0) left.splice(at, 1);
        return at >= 0;
      });
      const sorted = (unlimited.sort ?? []).map(({ field }) =>
        got.columns.findIndex((column) => column.name === field),
      );
      const rest = limit === undefined ? undefined : got.rows[limit.count];
      const adds = (unlimited.measures ?? []).every(({ name, agg }) => {
        if (rest === undefined || !["count_rows", "count", "sum"].includes(agg)) return true;
        const index = got.columns.findIndex((column) => column.name === name);
        // With a minimum, the rest does not bring the figure some group lacks.
        if (request.minimum !== undefined && rest[index] === null) return true;
        const total = left.reduce((sum, row) => sum + Number(row[index]), 0);
        return close(Number(rest[index]), total);
      });
      return (
        known &&
        adds &&
        picked.every((row, at) =>
          sorted.every((index) => close(row[index], want.rows[at]?.[index])),
        )
      );
    }

    /** How the source did against the engine with all the rows. */
    async function compare(shape: ShapeRequest): Promise<string> {
      const whole = await run(shape);
      const inSource = await run(shape, SMALL);
      const want = whole.outcome;
      const got = inSource.outcome;
      if (!inSource.run.truncated) return "not-truncated";
      if (!got.ok) {
        const { cause } = got.error.details;
        if (cause !== undefined) return `rejected ${String(cause)}`;
        return want.ok ? `failed ${got.error.message} ${JSON.stringify(got.error.details)}` : "ok";
      }
      if (!want.ok) return `answered where the engine fails: ${want.error.message}`;
      // Both without applying it would also give the same.
      if (shape.minimum !== undefined && want.result.withheld === undefined) return "no minimum";
      const rows = got.result.truncated
        ? want.result.rows.slice(0, got.result.rows.length)
        : want.result.rows;
      const same = got.result.truncated
        ? close(got.result.rows, rows)
        : close(got.result, want.result);
      if (
        same ||
        (freeOrder() && (await sameInAnotherOrder(shape, got.result, { ...want.result, rows })))
      )
        return "ok";
      return `differs ${JSON.stringify(got.result.rows.slice(0, 6))} != ${JSON.stringify(rows.slice(0, 6))}`;
    }

    const groups = (groupBy: string[], extra: Partial<PageShape> = {}): ShapeRequest => {
      const measures = extra.measures ?? [{ name: "cuantas", agg: "count_rows" as const }];
      return {
        shape: { groupBy, ...extra, measures },
        slots: { x: groupBy, y: measures.map((m) => m.name) },
      };
    };

    /** The same shape, without delivering what comes from fewer than `rows` rows. */
    const withMinimum = (request: ShapeRequest, rows: number, whole: boolean): ShapeRequest => {
      const measures = request.shape?.measures;
      if (measures === undefined) return request;
      const counts = measures.flatMap((measure) =>
        "field" in measure && ["sum", "avg", "min", "max"].includes(measure.agg)
          ? [{ name: `de_${measure.name}`, agg: "count" as const, field: measure.field }]
          : [],
      );
      const extra = [{ name: "filas", agg: "count_rows" as const }, ...counts];
      return {
        ...request,
        shape: { ...request.shape, measures: [...measures, ...extra] },
        keep: extra.map(({ name }) => name),
        minimum: {
          rows,
          groupRows: "filas",
          valueRows: Object.fromEntries(counts.map(({ name }) => [name.slice(3), name])),
          whole,
        },
      };
    };

    describe("el permiso por fila puesto en la fuente", () => {
      const names = ["Norte", "Ñu"];
      const numbers = [-7, 1, 2, 3, 5, 8, 13, 21, 34];
      let beto: Actor;
      const datasets = { plano: "", repetido: "", suelto: "" };

      beforeAll(async () => {
        const user = await insertUser(db, `beto-${uuidv7()}@ejemplo.test`);
        beto = await addMember(db, workspaceId, user.id, "editor");
        const text = await createUserAttribute({ db }, ana, {
          workspaceId,
          key: "nombres",
          type: "text",
        });
        const number = await createUserAttribute({ db }, ana, {
          workspaceId,
          key: "numeros",
          type: "number",
        });
        for (const [attributeId, values] of [
          [text.id, names],
          [number.id, numbers],
        ] as const) {
          const input = { workspaceId, attributeId };
          await setAttributeGrant({ db }, ana, {
            ...input,
            subject: { userId: ana.userId },
            grant: { all: true },
          });
          await setAttributeGrant({ db }, ana, {
            ...input,
            subject: { userId: beto.userId },
            grant: { all: false, values },
          });
        }
        const connection = await createConnection(roomy(makeDeps()), ana, {
          workspaceId,
          name: "Fuente con permisos",
          connectorId: service,
          config: source.reader,
        });
        const queries = {
          // An order that is not that of the key: it shows if it is lost on filtering.
          plano: "select * from v order by big desc, id desc",
          // Two columns with the same name: MySQL does not admit wrapping this query.
          repetido: "select id, t, c, c, i from v order by id",
          // Without a requested order, MariaDB also filters at the source.
          suelto: "select * from v",
        };
        for (const name of ["plano", "repetido", "suelto"] as const) {
          const created = await createDataset({ db }, ana, {
            workspaceId,
            connectionId: connection.id,
            name,
            query: queries[name],
            definition: { parameters: [], columns: [], references: [], summaryOf: null },
          });
          await saveVersion({ db }, ana, { workspaceId, datasetId: created.id, publish: true });
          await setDatasetAccess({ db }, ana, {
            workspaceId,
            datasetId: created.id,
            rows: [
              { column: "t", attributeId: text.id },
              { column: "i", attributeId: number.id },
            ],
            columns: [],
          });
          datasets[name] = created.id;
        }
      }, 60_000);

      it.each(["plano", "repetido", "suelto"] as const)(
        "con el dataset %s llegan las mismas filas que filtrando en la app",
        async (name) => {
          const read = (actor: Actor) =>
            runQuery(makeDeps(), actor, workspaceId, {
              target: { kind: "dataset", datasetId: datasets[name], source: "published" },
              params: {},
              origin: "editor",
            });
          const [all, mine] = [await read(ana), await read(beto)];
          const at = (column: string) => all.columns.findIndex((found) => found.name === column);
          const expected = all.rows.filter(
            (row) =>
              names.includes(row[at("t")] as string) && numbers.includes(row[at("i")] as number),
          );
          expect(expected.length).toBeGreaterThan(0);
          expect(expected.length).toBeLessThan(all.rows.length);
          const byId = (rows: readonly (readonly unknown[])[]) =>
            [...rows].sort((a, b) => Number(a[at("id")]) - Number(b[at("id")]));
          expect(name === "suelto" ? byId(mine.rows) : mine.rows).toEqual(expected);
        },
      );
    });

    describe("con la fuente resumiendo", () => {
      describe("lo que la fuente resume", () => {
        it.each([
          ["texto, que distingue mayúsculas, tildes y espacios al final", groups(["t"])],
          ["un número aproximado como clave, sin juntar los que se escriben igual", groups(["r"])],
          [
            "los primeros por dos claves, con la fila del resto",
            groups(["t", "i"], { limit: { count: 5, rest: true } }),
          ],
          [
            "el menor y el mayor de un decimal y de una fecha",
            groups(["e"], {
              measures: [
                { name: "menor", agg: "min", field: "n" },
                { name: "mayor", agg: "max", field: "d" },
                { name: "distintos", agg: "count_distinct", field: "r" },
              ],
            }),
          ],
          [
            "sumas y promedios exactos",
            groups(["c"], {
              measures: [
                { name: "suma", agg: "sum", field: "n" },
                { name: "media", agg: "avg", field: "big" },
              ],
            }),
          ],
        ])("%s", async (_, shape) => {
          expect(await compare(shape)).toBe("ok");
        });

        it.each([
          [
            "la suma de un número aproximado",
            groups(["e"], { measures: [{ name: "s", agg: "sum", field: "r" }] }),
            "measure_not_in_source",
          ],
          [
            "el menor de un número aproximado",
            groups(["e"], { measures: [{ name: "m", agg: "min", field: "r" }] }),
            "measure_not_in_source",
          ],
          [
            "un filtro por valor sobre un número aproximado",
            groups(["e"], {
              filters: [{ field: "d8", op: "gt", value: { kind: "value", value: 1 } }],
            }),
            "filter_not_in_source",
          ],
        ])("dice que no puede con %s", async (_, shape, cause) => {
          expect(await compare(shape)).toBe(`rejected ${cause}`);
        });
      });

      // One test per figure that orders: together they reached their deadline on GitHub.
      describe.each([
        ["el grupo que no llega al mínimo", 7, false, "id = 0"],
        ["el grupo al que le falta una cifra", 2, true, "id % 4 = 0 or id % 5 < 3"],
        ["solo la cifra que falta", 2, false, "id % 4 = 0 or id % 5 < 3"],
      ] as const)("con un mínimo, saca antes de cortar %s", (_, rows, whole, empty) => {
        it.each([
          ["la suma", "m"],
          ["el promedio", "p"],
          ["la clave", "g"],
        ])("ordenado por %s", async (_, field) => {
          target = await create(
            `Mínimo ${rows} ${whole} ${field}`,
            `select id div 9 as g, case when ${empty} then null else n end as m from v where id % 7 < 5`,
          );
          for (const direction of ["asc", "desc"] as const) {
            for (const rest of [true, false]) {
              const shape = groups(["g"], {
                measures: [
                  { name: "m", agg: "sum", field: "m" },
                  { name: "p", agg: "avg", field: "m" },
                ],
                sort: [{ field, direction }],
                limit: { count: 6, rest },
              });
              expect(await compare(withMinimum(shape, rows, whole))).toBe("ok");
            }
          }
        });
      });

      describe.each(["desordenado", "unido"] as const)(
        "con una consulta que pide su orden (%s)",
        (name) => {
          beforeEach(() => {
            target = others[name];
          });

          it.each<[string, ShapeRequest]>([
            [
              "las primeras filas",
              { shape: { limit: { count: 15, rest: false } }, slots: { columns: ["id"] } },
            ],
            [
              "las primeras filas por una columna",
              {
                shape: {
                  sort: [{ field: "i", direction: "desc" }],
                  limit: { count: 15, rest: false },
                },
                slots: { columns: ["id", "i"] },
              } as ShapeRequest,
            ],
            ["los grupos sin orden propio", groups(["t"])],
          ])("dice que no puede dar %s", async (_, shape) => {
            expect(await compare(shape)).toBe("rejected query_order_not_kept");
          });

          it.each<[string, ShapeRequest]>([
            ["un total", groups([], { measures: [{ name: "m", agg: "sum", field: "i" }] })],
            ["los grupos ordenados", groups(["t"], { sort: [{ field: "t", direction: "asc" }] })],
            [
              "los primeros grupos",
              groups(["i"], {
                sort: [{ field: "cuantas", direction: "desc" }],
                limit: { count: 6, rest: true },
              }),
            ],
          ])("sigue resumiendo %s", async (_, shape) => {
            expect(await compare(shape)).toBe("ok");
          });
        },
      );

      it.each([false, true])(
        "cortar por un promedio no desempata lo que la fuente redondeó (resto: %s)",
        async (rest) => {
          target = others.tasas;
          const shape = groups(["k"], {
            measures: [{ name: "p", agg: "avg", field: "v" }],
            sort: [{ field: "p", direction: "desc" }],
            // The three highest averages tie rounded: asking for two forces knowing which.
            limit: { count: 2, rest },
          });
          expect(await compare(shape)).toBe("ok");
        },
      );

      const formula = (name: string, text: string) => {
        const parsed = parseFormula(text, { kind: "dataset", isMeasure: (one) => one === "s" });
        if (!parsed.ok) throw new Error(`${text}: ${parsed.problem.reason}`);
        return { name, op: "formula", formula: parsed.formula } as const;
      };

      it("las fórmulas de un widget dan lo mismo que en el motor, sin ceros de relleno", async () => {
        const shape = groups(["e"], {
          measures: [{ name: "s", agg: "sum", field: "n" }],
          calculated: [
            formula("doble", "SUM([n]) * 2"),
            formula("parte", "[s] / TOTAL([s])"),
            formula("altos", 'SUM(IF([t] = "Norte", [i], 0))'),
          ],
          sort: [{ field: "e", direction: "asc" }],
        });
        const names = ["s", "doble", "parte", "altos"];
        const asked = { ...shape, slots: { x: ["e"], y: names } };
        expect(await compare(asked)).toBe("ok");
        const { outcome, run: ran } = await run(asked, SMALL);
        expect(ran.truncated).toBe(true);
        if (!outcome.ok) throw outcome.error;
        expect(JSON.stringify(outcome.result.rows)).not.toMatch(/\.\d*0{10}/);
      });

      it.each([
        // Pads it up to the decimals it promises.
        ["una condición", 'SUM(IF([t] = "Norte", [n], 0))'],
        // MariaDB pads it up to those it keeps, which are more.
        ["un producto", "SUM([n] * 0.5)"],
      ])("los ceros con que la base rellena %s no llegan al widget", async (_, text) => {
        const asked = {
          ...groups(["e"], {
            calculated: [formula("cifra", text)],
            sort: [{ field: "e", direction: "asc" }],
          }),
          slots: { x: ["e"], y: ["cifra"] },
        };
        const figures = async (maxRows?: number) => {
          const { outcome, run: ran } = await run(asked, maxRows);
          expect(ran.truncated).toBe(maxRows !== undefined);
          if (!outcome.ok) throw outcome.error;
          return outcome.result.rows.map((row) => String(row[1]));
        };
        const inSource = await figures(SMALL);
        expect(inSource.length).toBeGreaterThan(1);
        for (const figure of inSource) expect(figure).not.toMatch(/\.\d*0{10}/);
        expect(inSource.map(Number)).toEqual((await figures()).map(Number));
      });

      it("una consulta muy anidada se resume mientras la base la admite, y si no lo dice", async () => {
        const outcomes: string[] = [];
        for (let depth = 56; depth <= 62; depth += 1) {
          const query = Array.from({ length: depth }).reduce<string>(
            (inner, _, at) => `select * from (${inner}) as n${at}`,
            "select * from v",
          );
          target = await create(`Anidada ${depth}`, query);
          outcomes.push(
            await compare(
              groups(["i"], {
                sort: [{ field: "i", direction: "asc" }],
                limit: { count: 5, rest: true },
              }),
            ),
          );
        }
        // Up to a depth, fine; from there on, the rejection. Never a database error.
        const refused = outcomes.indexOf("rejected too_nested");
        expect(refused).toBeGreaterThan(0);
        expect(outcomes.slice(0, refused)).toEqual(Array(refused).fill("ok"));
        expect(new Set(outcomes.slice(refused))).toEqual(new Set(["rejected too_nested"]));
      }, 60_000);

      // They go in batches, each with its seed and its deadline: together they passed the deadline
      // with the machine loaded.
      it.each(
        Array.from({ length: BATCHES }, (_, batch) => ({
          batch: batch + 1,
          over: (["sencillo", "desordenado", "unido"] as const)[batch % 3] ?? "sencillo",
        })),
      )(
        "formas al azar, tanda $batch ($over): lo mismo que el motor, o dice que no puede",
        async ({ batch, over }) => {
          target = over === "sencillo" ? datasetId : others[over];
          const sample = await run({ shape: {}, slots: { columns: COLUMNS } });
          if (!sample.outcome.ok) throw sample.outcome.error;
          const { columns, rows } = sample.outcome.result;
          let seed = 20260100 + batch;
          const random = () => {
            seed = (seed * 48271) % 2147483647;
            return seed / 2147483647;
          };
          const pick = <T>(values: readonly T[]) =>
            values[Math.floor(random() * values.length)] as T;
          const literal = (field: string) => {
            const at = columns.findIndex((column) => column.name === field);
            const found = pick(rows.map((row) => row[at]).filter((value) => value !== null));
            return { kind: "value" as const, value: found as never };
          };
          const filter = () => {
            const field = pick(COLUMNS.filter((column) => column !== "j"));
            const type = columns.find((column) => column.name === field)?.type;
            if (random() < 0.15 || type === "binary") {
              return { field, op: pick(["is_null", "not_null"] as const) };
            }
            const op = pick(["eq", "ne", "gt", "lte"] as const);
            return { field, op, value: literal(field) };
          };
          const direction = () => pick(["asc", "desc"] as const);
          const randomShape = (): ShapeRequest => {
            const filters = random() < 0.3 ? [filter()] : undefined;
            const limit =
              random() < 0.75
                ? { count: 1 + Math.floor(random() * 12), rest: random() < 0.6 }
                : undefined;
            if (random() < 0.15) {
              const picked = [...new Set([pick(COLUMNS), pick(COLUMNS), "id"])];
              const sort = [{ field: pick(picked), direction: direction() }];
              const top = limit === undefined ? {} : { limit: { count: limit.count, rest: false } };
              return {
                shape: { ...(filters ? { filters } : {}), sort, ...top } as PageShape,
                slots: { columns: picked },
              };
            }
            const groupBy = [
              ...new Set(
                Array.from({ length: Math.floor(random() * 3) }, () =>
                  pick(COLUMNS.filter((column) => column !== "j")),
                ),
              ),
            ];
            const measures = Array.from({ length: 1 + Math.floor(random() * 3) }, (_, k) => {
              const agg = pick([
                "count_rows",
                "count",
                "count_distinct",
                "sum",
                "avg",
                "min",
                "max",
              ] as const);
              const name = `m${k}`;
              if (agg === "count_rows") return { name, agg };
              const field =
                agg === "sum" || agg === "avg"
                  ? pick(NUMERIC)
                  : agg === "min" || agg === "max"
                    ? pick(ORDERABLE)
                    : pick(COLUMNS.filter((column) => column !== "j"));
              return { name, agg, field };
            });
            const names = [...groupBy, ...measures.map((measure) => measure.name)];
            const sort =
              random() < 0.7 ? [{ field: pick(names), direction: direction() }] : undefined;
            return groups(groupBy, {
              measures,
              ...(filters ? { filters } : {}),
              ...(sort ? { sort } : {}),
              ...(limit ? { limit } : {}),
            } as Partial<PageShape>);
          };

          const wrong: string[] = [];
          let answered = 0;
          for (let n = 0; n < SHAPES_PER_BATCH; n += 1) {
            const random = randomShape();
            // One of every two, with the minimum of rows set for an agent (ADR 0271).
            const shape = n % 2 === 0 ? random : withMinimum(random, 2 + (n % 5), n % 3 === 0);
            const outcome = await compare(shape);
            if (outcome === "ok") answered += 1;
            else if (outcome !== "not-truncated" && !outcome.startsWith("rejected ")) {
              wrong.push(
                `${JSON.stringify([shape.shape, shape.minimum])} ${outcome.slice(0, 600)}`,
              );
            }
          }
          expect(wrong).toEqual([]);
          // That it really was compared. With a requested order, a part is rejected because of the
          // order.
          expect(answered).toBeGreaterThan(SHAPES_PER_BATCH / (over === "sencillo" ? 3 : 5));
        },
        120_000,
      );
    });
  });
}

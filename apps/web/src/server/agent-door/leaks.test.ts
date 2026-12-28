/**
 * Las pruebas de fuga de datos hacia agentes (F2b tarea 6, ADR 0271). Un agente con una llave de
 * verdad llama por la puerta, y se mira el texto entero de cada respuesta:
 *
 * - lo oculto, lo sensible y lo de otro espacio no salen con ningún rol ni con ningún nivel;
 * - con «solo cifras resumidas» no sale una fila, ni una cifra con menos filas detrás que las que
 *   eligió quien administra, ni nada que permita despejarla en la misma respuesta;
 * - con «ningún dato» no sale un valor, y la fuente ni se consulta;
 * - el nivel vale desde la llamada siguiente, y ni la caché ni la copia guardada lo esquivan.
 *
 * Los datos son los de `testing/data-world.ts`, inventados; las cifras van calculadas a mano.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SAMPLE_PASSWORD } from "@mixto/connectors/testing";
import {
  type Actor,
  AGENT_SUMMARY_INITIAL,
  type AgentAnswer,
  type AgentOutputLevel,
  CALCULATED_OPS,
  createLogger,
  isAppError,
  plainColumn,
  toPublicError,
} from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { type Database, dataset, pageVersion } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import {
  createDiskFileStore,
  createPostgresCache,
  createPostgresMaterializationStore,
  createResultCache,
  type PostgresMaterializationStore,
} from "@mixto/platform";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { createSecurityLog } from "../auth/security-log";
import { createConnection } from "../connections";
import { createUserAttribute, setAttributeGrant, setDatasetAccess } from "../data-access";
import { createDataset, saveVersion } from "../datasets";
import { type QueryRunRequest, runQuery } from "../query-run";
import { savedPlaceOf } from "../saved-copy";
import {
  DEFAULT_SAVED,
  refreshSavedDataset,
  type SavedDatasetDeps,
  setSavedDataset,
} from "../saved-datasets";
import { roomy } from "../test-helpers";
import type { AgentDoorDeps } from "./door";
import { buildToolRegistry } from "./registry";
import { connectAgent, ORIGIN, type TestAgent } from "./testing/client";
import {
  DATA_MARKS,
  type DataWorld,
  HIDDEN,
  LONE,
  pageWith,
  SENSITIVE,
  seedData,
  setLevel,
  setSummary,
  testShapeRunner,
} from "./testing/data-world";

const LEVELS = ["structure", "aggregates", "rows"] as const satisfies readonly AgentOutputLevel[];
const READERS = ["preview_widget_data", "profile_dataset", "query_dataset"];
const EDITING_ROLES = ["owner", "admin", "editor"] as const;

type Data = {
  columns: {
    name: string;
    masked: boolean;
    empty?: number | null;
    distinct?: number | null;
    min?: unknown;
    max?: unknown;
    top?: { value: unknown; rows: number }[] | null;
  }[];
  rows: unknown;
  withheldGroups: number;
  withheldValues: number;
  restRow: number | null;
  rareValues: boolean;
  savedCopy: { readAt: string; late: boolean } | null;
  agentsReceive: AgentOutputLevel;
};

const MAX_AGE_MS = 24 * 3600_000;
const runner = await testShapeRunner();
let t: TestDatabase;
let db: Database;
let dir: string;
let world: DataWorld;
let deps: AgentDoorDeps;
/** Lo que la app escribió en su registro. */
let lines: string[] = [];

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  dir = await mkdtemp(join(tmpdir(), "mixto-fuga-"));
  world = await seedData(db, runner);
  const logger = createLogger({ level: "debug", sink: (line) => lines.push(line) });
  const cache = createPostgresCache(db);
  const results = createResultCache({
    cache,
    files: createDiskFileStore(dir),
    inlineMaxBytes: 256 * 1024,
    maxAgeMs: MAX_AGE_MS,
  });
  deps = {
    db,
    logger,
    registry: buildToolRegistry(),
    widgets: world.services.widgets,
    connectors: world.services.connectors,
    // Con la caché puesta: es por donde la respuesta de uno podría llegarle a otro.
    query: {
      ...world.services.query,
      logger,
      queryCache: {
        results,
        cache,
        installation: { kind: "none" },
        maxAgeMs: MAX_AGE_MS,
        now: () => new Date(),
      },
    },
    runner,
    securityLog: createSecurityLog({ logger, timers: false }),
    appOrigin: ORIGIN,
    addressOf: () => null,
    trackAddress: false,
    fingerprintSecret: "un secreto de prueba con largo suficiente",
  };
});
beforeEach(async () => {
  lines = [];
  await db.execute(sql`truncate cache_entry`);
  await setLevel(db, world.own, "rows");
  await setSummary(db, world.own, AGENT_SUMMARY_INITIAL);
});
afterAll(async () => {
  await runner.close();
  await t?.drop();
  await rm(dir, { recursive: true, force: true });
});

const agentOf = (actor: Actor): Promise<TestAgent<Data>> =>
  connectAgent<Data>(deps, db, actor, "data");

const asPerson = (actor: Actor, change: Partial<QueryRunRequest> = {}) =>
  runQuery(deps.query, actor, world.own.workspaceId, {
    target: { kind: "dataset", datasetId: world.own.datasetId, source: "published" },
    params: {},
    origin: "page",
    ...change,
  });

const sum = { name: "total", agg: "sum", field: "kilos" };
const count = { name: "filas", agg: "count_rows" };
const by = (groupBy: string[], measures: object[] = [sum], more: object = {}) => ({
  shape: { groupBy, measures, ...more },
  slots: {
    rows: groupBy,
    values: measures.map((measure) => (measure as { name: string }).name),
  },
});
const rowsOf = (field: string, value: string) => ({
  filters: [{ field, op: "eq", value: { kind: "value", value } }],
});

/** Todo lo que un agente puede intentar sobre un dataset, también lo que se rechaza. */
function attempts(datasetId: string, filteredId: string): [string, object][] {
  const all = ["parcela", "kilos", "dia", "encargado", "nota"];
  const preview = (widget: Parameters<typeof pageWith>[1]): [string, object] => [
    "preview_widget_data",
    pageWith(datasetId, widget),
  ];
  return [
    ["query_dataset", { dataset: datasetId }],
    ["query_dataset", { dataset: datasetId, columns: ["encargado", "parcela"] }],
    ["query_dataset", { dataset: datasetId, columns: ["nota"] }],
    ["query_dataset", { dataset: filteredId, params: { parcela: "cerro-onice" } }],
    ["query_dataset", { dataset: filteredId, params: { parcela: { x: 1 } } }],
    ["profile_dataset", { dataset: datasetId }],
    ["profile_dataset", { dataset: datasetId, columns: ["encargado"] }],
    ["profile_dataset", { dataset: datasetId, columns: ["nota"] }],
    ["profile_dataset", { dataset: filteredId, params: { parcela: "cerro-onice" } }],
    ...all.map((field) => preview({ slots: { rows: [field] } })),
    ...all.map((field) => preview(by([field], [count]))),
    ...all.map((field) =>
      preview({
        shape: { sort: [{ field, direction: "desc" }], limit: { count: 1, rest: false } },
        slots: { rows: ["parcela"] },
      }),
    ),
    ...["min", "max", "count_distinct"].flatMap((agg) =>
      all.map((field) => preview(by(["parcela"], [{ name: "cifra", agg, field }]))),
    ),
    // Preguntar por un valor sensible u oculto con un filtro: la respuesta no puede decir si está.
    preview(by(["parcela"], [count], rowsOf("encargado", "persona-lazuli"))),
    preview(by(["parcela"], [count], rowsOf("nota", "apunte-basalto"))),
  ];
}

describe("ningún rol y ningún nivel deja salir lo protegido", () => {
  it.each(LEVELS.flatMap((level) => EDITING_ROLES.map((role) => [level, role] as const)))(
    "nivel %s, un %s",
    async (level, role) => {
      await setLevel(db, world.own, level);
      const agent = await agentOf(await world.own.person(role));
      const before = world.source.activity.queries;
      let answered = 0;
      for (const [tool, input] of attempts(world.own.datasetId, world.own.filteredId)) {
        const { ok, text, error } = await agent.call(tool, input);
        answered += ok ? 1 : 0;
        const where = `${tool} ${JSON.stringify(input)}`;
        // La entrada nombra algunos valores; la respuesta no los puede repetir.
        for (const mark of [...SENSITIVE, ...HIDDEN, ...DATA_MARKS.elsewhere]) {
          expect(text, where).not.toContain(mark);
        }
        // La parcela de una sola fila. Su peso sí puede salir, como el mayor de la columna entera: el
        // rango de un número o de una fecha es una cifra resumida.
        if (level !== "rows") expect(text, where).not.toContain(LONE);
        if (level === "structure") {
          expect(error, where).toBeDefined();
          expect(text, where).not.toContain("loma-amatista");
        }
      }
      if (level === "structure") {
        expect(answered).toBe(0);
        expect(world.source.activity.queries).toBe(before);
      } else {
        // Que no salga nada porque nada funciona no sería una prueba.
        expect(answered).toBeGreaterThan(8);
      }
    },
    60_000,
  );

  it("quien es de otro espacio no alcanza el dataset", async () => {
    const outsider = await agentOf(world.far.owner);
    for (const [tool, input] of attempts(world.own.datasetId, world.own.filteredId)) {
      const { text } = await outsider.call(tool, input);
      for (const mark of [...DATA_MARKS.data, ...SENSITIVE, ...HIDDEN, ...DATA_MARKS.structure]) {
        expect(text, tool).not.toContain(mark);
      }
    }
  }, 60_000);
});

describe("la matriz de permisos", () => {
  it.each(["owner", "admin", "editor", "viewer"])("un %s", async (role) => {
    const actor = await world.own.person(role);
    const reading = await agentOf(actor);
    const looking = await connectAgent<Data>(deps, db, actor, "structure");
    const offered = role === "viewer" ? [] : READERS;
    expect((await reading.offered()).filter((name) => READERS.includes(name))).toEqual(offered);
    expect((await looking.offered()).filter((name) => READERS.includes(name))).toEqual([]);
    const grouped = pageWith(world.own.datasetId, by(["parcela"]));
    for (const [tool, input] of [
      ["query_dataset", { dataset: world.own.datasetId }],
      ["profile_dataset", { dataset: world.own.datasetId }],
      ["preview_widget_data", grouped],
    ] as const) {
      const reply = await reading.call(tool, input);
      if (role === "viewer") {
        expect(reply.error).toMatchObject({ code: "forbidden", reason: "missing_permission" });
      } else {
        expect(reply.ok, `${tool} ${reply.error?.reason}`).toBe(true);
      }
      expect((await looking.call(tool, input)).error?.reason).toMatch(/^missing_/);
    }
  });
});

describe("las columnas sensibles", () => {
  it("la dueña las ve en la app y su agente no, sin importar quién llenó la caché", async () => {
    const { owner, datasetId } = world.own;
    const agent = await agentOf(owner);
    const seen = async () => {
      const { columns, rows } = await asPerson(owner);
      const at = columns.findIndex((column) => column.name === "encargado");
      return rows.map((row) => row[at]);
    };
    const received = async () => {
      const reply = await agent.call("query_dataset", { dataset: datasetId });
      const at = reply.data.columns.findIndex((column) => column.name === "encargado");
      expect(reply.data.columns[at]?.masked).toBe(true);
      return (reply.data.rows as unknown[][]).map((row) => row[at]);
    };
    const nothing = [null, null, null, null, null, null];
    for (const order of [
      ["person", "agent"],
      ["agent", "person"],
    ]) {
      await db.execute(sql`truncate cache_entry`);
      for (const who of [...order, ...order]) {
        if (who === "agent") expect(await received()).toEqual(nothing);
        else expect(new Set(await seen())).toEqual(new Set(SENSITIVE));
      }
    }
  });

  it("filtrar, agrupar u ordenar por una sensible no dice nada de ella", async () => {
    const agent = await agentOf(world.own.owner);
    const { datasetId } = world.own;
    const preview = (widget: Parameters<typeof pageWith>[1]) =>
      agent.call("preview_widget_data", pageWith(datasetId, widget));
    const asked = await preview(by(["parcela"], [count], rowsOf("encargado", "persona-granate")));
    const invented = await preview(by(["parcela"], [count], rowsOf("encargado", "nadie")));
    expect(asked.text.replace(/"callId":"[^"]*"/, "")).toBe(
      invented.text.replace(/"callId":"[^"]*"/, ""),
    );
    expect((await preview(by(["encargado"], [count]))).data.rows).toEqual([[null, 6]]);
    const profile = await agent.call("profile_dataset", {
      dataset: datasetId,
      columns: ["encargado"],
    });
    expect(profile.data.columns).toEqual([
      {
        name: "encargado",
        type: "text",
        masked: true,
        empty: null,
        distinct: null,
        min: null,
        max: null,
        top: null,
      },
    ]);
  });

  it("el SQL libre no es un atajo: con columnas protegidas, un agente no lo corre", async () => {
    const target: QueryRunRequest["target"] = {
      kind: "ad_hoc",
      connectionId: world.own.connectionId,
      text: 'select * from "huerto"."cosecha"',
      parameters: [],
    };
    expect((await asPerson(world.own.owner, { target, origin: "editor" })).rows).toHaveLength(6);
    const before = world.source.activity.queries;
    const failed = await asPerson(world.own.owner, { target, origin: "agent" }).catch((e) => e);
    expect(toPublicError(failed)).toMatchObject({
      code: "forbidden",
      details: { reason: "data_access_restricted" },
    });
    expect(world.source.activity.queries).toBe(before);
  });
});

describe("solo cifras resumidas", () => {
  let agent: TestAgent<Data>;
  beforeAll(async () => {
    agent = await agentOf(world.own.owner);
  });
  beforeEach(async () => {
    await setLevel(db, world.own, "aggregates");
  });
  const preview = (widget: Parameters<typeof pageWith>[1]) =>
    agent.call("preview_widget_data", pageWith(world.own.datasetId, widget));

  it("las filas no salen, y se dice qué pedir en su lugar", async () => {
    const rows = await agent.call("query_dataset", { dataset: world.own.datasetId });
    expect(rows.error).toMatchObject({ code: "forbidden", reason: "agent_output_restricted" });
    expect(rows.error?.hint).toContain("profile_dataset");
    const plain = await preview({ slots: { rows: ["parcela"] } });
    expect(plain.error).toMatchObject({ code: "forbidden", reason: "agent_output_restricted" });
  });

  it("un grupo de una sola fila no sale, y se dice cuántos faltan", async () => {
    const { data } = await preview(by(["parcela"], [sum, count]));
    expect(data.rows).toEqual([
      ["loma-amatista", "30.75", 3],
      ["vega-topacio", "16.00", 2],
    ]);
    expect(data.withheldGroups).toBe(1);
    expect(data.columns.map((column) => column.name)).toEqual(["parcela", "total", "filas"]);
  });

  it("agrupar sin medir no lista los valores que están en una sola fila", async () => {
    const { data } = await preview({
      shape: { groupBy: ["parcela"] },
      slots: { rows: ["parcela"] },
    });
    expect(data.rows).toEqual([["loma-amatista"], ["vega-topacio"]]);
    expect(data.withheldGroups).toBe(1);
  });

  it("filtrar hasta dejar una fila tampoco la entrega", async () => {
    for (const filter of [rowsOf("parcela", LONE), rowsOf("dia", "2026-03-03")]) {
      const { data } = await preview({
        shape: { measures: [sum], ...filter },
        slots: { value: ["total"] },
        type: "kpi-card",
      });
      expect(data.rows).toEqual([]);
      expect(data.withheldGroups).toBe(1);
    }
  });

  it("una cifra que sale de un solo valor va en nulo, aunque el grupo tenga más filas", async () => {
    // El 2 de marzo hay dos filas y una sin pesar: el total del día es el de la otra.
    const { data } = await preview(by(["dia"], [sum, count], rowsOf("dia", "2026-03-02")));
    expect(data.rows).toEqual([["2026-03-02", null, 2]]);
    expect(data.withheldValues).toBe(1);
  });

  it("la fila del resto no junta lo que no se entregó", async () => {
    const top = (rows: number, more: object = {}) =>
      preview(
        by(["parcela"], [count], {
          ...more,
          sort: [
            { field: "filas", direction: "desc" },
            { field: "parcela", direction: "asc" },
          ],
          limit: { count: rows, rest: true },
        }),
      );
    // Con una parcela, en el resto estaría la única fila de cerro; con dos, sería solo esa.
    for (const rows of [1, 2]) {
      const { data } = await top(rows);
      expect(data).toMatchObject({ restRow: null, restWithheld: true, withheldGroups: 1 });
      expect(data.rows).toHaveLength(rows);
    }
    const others = { value: { kind: "value", value: LONE } };
    const whole = await top(1, { filters: [{ field: "parcela", op: "ne", ...others }] });
    expect(whole.data).toMatchObject({ restRow: 1, restWithheld: false, withheldGroups: 0 });
    expect((whole.data.rows as unknown[][])[1]).toEqual([null, 2]);
  });

  it("un calculado con una cifra de un solo valor calla el grupo entero", async () => {
    // Con las filas del día a la vista, la razón devolvería el total que va en nulo.
    const { data } = await preview({
      shape: {
        groupBy: ["dia"],
        measures: [sum, count],
        calculated: [{ name: "razon", op: "ratio", numerator: "total", denominator: "filas" }],
        ...rowsOf("dia", "2026-03-02"),
      },
      slots: { rows: ["dia"], values: ["filas", "razon"] },
    });
    expect(data.rows).toEqual([]);
    expect(data.withheldGroups).toBe(1);
  });

  it("el menor y el mayor salen de las columnas que eligió quien administra", async () => {
    const range = (field: string) =>
      preview({
        shape: { measures: [{ name: "mayor", agg: "max", field }] },
        slots: { values: ["mayor"] },
        type: "text",
        options: { text: "El mayor" },
      });
    const refused = "agent_output_extremes";
    expect((await range("parcela")).error?.reason).toBe(refused);
    expect((await range("dia")).data.rows).toEqual([["2026-03-05"]]);
    await setSummary(db, world.own, { ...AGENT_SUMMARY_INITIAL, extremes: "all" });
    expect((await range("parcela")).data.rows).toEqual([["vega-topacio"]]);
    await setSummary(db, world.own, { ...AGENT_SUMMARY_INITIAL, extremes: "none" });
    expect((await range("dia")).error?.reason).toBe(refused);
    const profile = await agent.call("profile_dataset", { dataset: world.own.datasetId });
    expect(profile.data.columns.find(({ name }) => name === "kilos")).toMatchObject({
      distinct: 5,
      min: null,
      max: null,
    });
  });

  it("cuántas filas hay detrás de cada cifra lo elige quien administra, y rige al tiro", async () => {
    const rowsWith = async (minRows: number) => {
      await setSummary(db, world.own, { ...AGENT_SUMMARY_INITIAL, minRows });
      const { data } = await preview(by(["parcela"], [sum, count]));
      return { rows: data.rows, withheld: data.withheldGroups };
    };
    // Sin orden pedido, por la clave (ADR 0282).
    expect(await rowsWith(1)).toEqual({
      rows: [
        [LONE, "99.00", 1],
        ["loma-amatista", "30.75", 3],
        ["vega-topacio", "16.00", 2],
      ],
      withheld: 0,
    });
    // Loma tiene tres filas y una sin pesar: su total sale de dos.
    expect(await rowsWith(3)).toEqual({ rows: [["loma-amatista", null, 3]], withheld: 2 });
    expect(await rowsWith(4)).toEqual({ rows: [], withheld: 3 });
  });

  describe("nada de una respuesta cambia con el valor que no se entregó", () => {
    // Tres espacios iguales salvo por lo que pesa la única fila de cerro: más que las demás parcelas,
    // o menos. Si alguna respuesta los distingue, algo se sabe de ese valor. Una operación nueva no
    // compila hasta sumarla aquí.
    let asked: { from: TestAgent<Data>; id: string }[] = [];
    beforeAll(async () => {
      const twins = await Promise.all(
        ["512.00", "0.25"].map(async (kilos) => {
          const other = await seedData(db, runner, kilos);
          await setLevel(db, other.own, "aggregates");
          const from = await connectAgent<Data>(
            {
              ...deps,
              connectors: other.services.connectors,
              query: { ...deps.query, registry: other.services.query.registry },
            },
            db,
            other.own.owner,
            "data",
          );
          return { from, id: other.own.datasetId };
        }),
      );
      // Son muchas llamadas: con su propia llave no topan con las de las otras pruebas.
      const own = await agentOf(world.own.owner);
      asked = [{ from: own, id: world.own.datasetId }, ...twins];
    });
    const alone = parseFormula(`TOTAL(SUM(IF([parcela] = "${LONE}", [kilos], 0)))`, {
      kind: "dataset",
      isMeasure: () => false,
    });
    if (!alone.ok) throw new Error(alone.problem.reason);
    const calculated: Record<(typeof CALCULATED_OPS)[number], object> = {
      ratio: { name: "calculo", op: "ratio", numerator: "total", denominator: "filas" },
      share: { name: "calculo", op: "share", field: "total" },
      cumulative: { name: "calculo", op: "cumulative", field: "total" },
      // Elige el grupo que no sale y lo entrega en todos los demás.
      formula: { name: "calculo", op: "formula", formula: alone.formula },
    };
    const biggest = [{ field: "filas", direction: "desc" }];
    const byName = [{ field: "parcela", direction: "asc" }];
    const byWeight = (["asc", "desc"] as const).map((direction) => [{ field: "total", direction }]);
    const shapes = [
      {},
      { sort: biggest },
      // Cerro queda bajo el límite, sola: con resto, sin resto y sin nada bajo el límite.
      ...[true, false].map((rest) => ({ sort: biggest, limit: { count: 2, rest } })),
      { sort: biggest, limit: { count: 3, rest: false } },
      // Cerro queda entre los primeros.
      ...[true, false].map((rest) => ({ sort: byName, limit: { count: 1, rest } })),
      {
        filters: [
          { field: "parcela", op: "in", value: { kind: "value", value: [LONE, "vega-topacio"] } },
        ],
      },
    ];
    const weighed = byWeight.flatMap((sort) => [
      { sort },
      ...[true, false].map((rest) => ({ sort, limit: { count: 1, rest } })),
    ]);
    // Rechazar todo también pasaría la comparación: estas tienen que entregar algo.
    const DELIVERS: (string | null)[] = [null, "ratio"];
    const CASES = [
      ["sin calcular", null],
      ...CALCULATED_OPS.map((op) => [`con el cálculo ${op}`, op] as const),
    ] as const;
    it.each(CASES)("%s", async (_, op) => {
      let delivered = 0;
      for (const shape of op === null ? [...shapes, ...weighed] : shapes) {
        const widget = {
          shape: {
            groupBy: ["parcela"],
            measures: [sum, count],
            ...(op === null ? {} : { calculated: [calculated[op]] }),
            ...shape,
          },
          slots: { rows: ["parcela"], values: ["total", "filas", ...(op ? ["calculo"] : [])] },
        };
        const seen = await Promise.all(
          asked.map(async ({ from, id }) => {
            const { ok, data, error } = await from.call(
              "preview_widget_data",
              pageWith(id, widget),
            );
            return ok ? { data } : { reason: error?.reason };
          }),
        );
        const [first, ...others] = seen;
        expect(others).toHaveLength(2);
        for (const other of others) expect(other, JSON.stringify(shape)).toEqual(first);
        if (first && "data" in first) delivered += 1;
        else {
          const reason = op === "formula" ? "agent_output_formula" : "agent_output_small_groups";
          expect(first).toEqual({ reason });
        }
      }
      expect(delivered > 0).toBe(DELIVERS.includes(op));
    });
  });

  it("la parte del total y el acumulado salen cuando no falta ningún grupo", async () => {
    const known = { field: "parcela", op: "ne", value: { kind: "value", value: LONE } };
    for (const op of ["share", "cumulative"] as const) {
      const ask = (more: object) =>
        preview({
          shape: {
            groupBy: ["parcela"],
            measures: [sum],
            calculated: [{ name: "calculo", op, field: "total" }],
            ...more,
          },
          slots: { rows: ["parcela"], values: ["calculo"] },
        });
      const { data } = await ask({ filters: [known] });
      expect((data.rows as unknown[][]).map(([name]) => name)).toEqual([
        "loma-amatista",
        "vega-topacio",
      ]);
      // Tampoco si lo que falta queda bajo el límite: decirlo sería decir dónde cae.
      const under = await ask({
        sort: [{ field: "parcela", direction: "desc" }],
        limit: { count: 1, rest: false },
      });
      expect(under.error?.reason).toBe("agent_output_small_groups");
    }
  });

  it("restar dos respuestas sí llega a una fila: es lo que avisan la pantalla y el ADR", async () => {
    const total = async (filters: object[]) => {
      const { data } = await preview({
        shape: { measures: [sum], ...(filters.length === 0 ? {} : { filters }) },
        slots: { value: ["total"] },
        type: "kpi-card",
      });
      return Number((data.rows as unknown[][])[0]?.[0]);
    };
    const all = await total([]);
    const others = await total([
      { field: "parcela", op: "ne", value: { kind: "value", value: LONE } },
    ]);
    expect(all - others).toBe(99);
    expect(es.connections.agentOutput.hints.aggregates).toContain("se restan entre sí");
    expect(en.connections.agentOutput.hints.aggregates).toContain("subtracted from each other");
  });

  it("quien no dice qué entrega cuenta como filas, y una regla más floja que la elegida no corre", async () => {
    const ask = (agentAnswer?: AgentAnswer) =>
      asPerson(world.own.owner, { origin: "agent", ...(agentAnswer ? { agentAnswer } : {}) }).then(
        () => "corre",
        (error: unknown) => (isAppError(error) ? error.details.reason : error),
      );
    const summary = { kind: "aggregates", ...AGENT_SUMMARY_INITIAL } as const;
    const before = world.source.activity.queries;
    expect(await ask()).toBe("agent_output_restricted");
    expect(await ask({ ...summary, minRows: 1 })).toBe("agent_output_changed");
    expect(await ask({ ...summary, extremes: "all" })).toBe("agent_output_changed");
    expect(world.source.activity.queries).toBe(before);
    expect(await ask(summary)).toBe("corre");
  });

  it("un acumulado que dejaría ver un grupo de una fila se rechaza", async () => {
    const running = await preview({
      shape: {
        groupBy: ["parcela"],
        measures: [sum],
        calculated: [{ name: "acumulado", op: "cumulative", field: "total" }],
      },
      slots: { rows: ["parcela"], values: ["acumulado"] },
    });
    expect(running.error?.reason).toBe("agent_output_small_groups");
    expect(running.text).not.toContain("145.75");
  });

  it("el perfil da las cifras y calla los valores de una sola fila", async () => {
    const { data } = await agent.call("profile_dataset", {
      dataset: world.own.datasetId,
      columns: ["parcela", "kilos"],
    });
    expect(data).toMatchObject({
      rows: 6,
      rareValues: false,
      columns: [
        {
          name: "parcela",
          empty: 0,
          distinct: 3,
          top: [
            { value: "loma-amatista", rows: 3 },
            { value: "vega-topacio", rows: 2 },
          ],
        },
        { name: "kilos", empty: 1, distinct: 5, min: "7.00", top: [] },
      ],
    });
  });

  it("el perfil de menos filas que el mínimo no dice nada de ellas", async () => {
    const reply = await agent.call("profile_dataset", {
      dataset: world.own.filteredId,
      params: { parcela: LONE },
    });
    expect(reply.data.rows).toBeNull();
    for (const column of reply.data.columns) {
      expect(column).toMatchObject({ empty: null, distinct: null, min: null, max: null });
      expect(column.top ?? []).toEqual([]);
    }
  });
});

describe("el nivel lo decide la conexión", () => {
  it("vale desde la llamada siguiente, con la caché llena", async () => {
    const agent = await agentOf(world.own.owner);
    const read = () => agent.call("query_dataset", { dataset: world.own.datasetId });
    expect((await read()).ok).toBe(true);
    await asPerson(world.own.owner);
    await setLevel(db, world.own, "structure");
    const before = world.source.activity.queries;
    const closed = await read();
    expect(closed.error?.reason).toBe("agent_output_restricted");
    expect(closed.text).not.toContain("loma-amatista");
    expect(world.source.activity.queries).toBe(before);
    // La persona sigue viendo lo suyo.
    expect((await asPerson(world.own.owner)).rows).toHaveLength(6);
    await setLevel(db, world.own, "rows");
    expect((await read()).ok).toBe(true);
  });

  it("sin elección sigue a la instalación, y sin instalación no sale nada", async () => {
    await setLevel(db, world.own, null);
    const actor = await world.own.person("editor");
    for (const [agentOutput, expected] of [
      ["rows", "rows"],
      ["aggregates", "aggregates"],
      ["structure", "structure"],
      [undefined, "structure"],
    ] as const) {
      const { agentOutput: _, ...query } = deps.query;
      const agent = await connectAgent<Data>(
        { ...deps, query: agentOutput === undefined ? query : { ...query, agentOutput } },
        db,
        actor,
        "data",
      );
      const target = world.own.datasetId;
      const known = await agent.call("get_dataset", { dataset: target });
      expect(known.data.agentsReceive).toBe(expected);
      expect((await agent.call("query_dataset", { dataset: target })).ok).toBe(expected === "rows");
      expect((await agent.call("profile_dataset", { dataset: target })).ok).toBe(
        expected !== "structure",
      );
    }
  });

  it("mover el dataset a otra conexión lo deja con el nivel de esa", async () => {
    const { owner, workspaceId, connectionId, datasetId } = world.own;
    const closed = await createConnection(roomy(deps.query), owner, {
      workspaceId,
      name: "Bodega cerrada",
      connectorId: "memory-sql",
      config: { ...(await savedConfig()), password: SAMPLE_PASSWORD },
    });
    await setLevel(db, { ...world.own, connectionId: closed.id }, "structure");
    const agent = await agentOf(owner);
    const read = () => agent.call("query_dataset", { dataset: datasetId });
    expect((await read()).ok).toBe(true);
    const move = (to: string) =>
      db.update(dataset).set({ connectionId: to }).where(eq(dataset.id, datasetId));
    try {
      await move(closed.id);
      expect((await read()).error?.reason).toBe("agent_output_restricted");
    } finally {
      await move(connectionId);
    }
  });
});

async function savedConfig(): Promise<Record<string, unknown>> {
  const found = await db.execute<{ config: Record<string, unknown> }>(
    sql`select config from connection where id = ${world.own.connectionId}`,
  );
  return found.rows[0]?.config ?? {};
}

describe("el agente responde con los permisos de quien pregunta", () => {
  it("recibe solo las filas de la persona, y las mismas que ella ve en la app", async () => {
    const { owner, workspaceId, connectionId } = world.own;
    const editor = await world.own.person("editor");
    const inApp = await asPerson(owner);
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId,
      name: "Cosechas por alcance",
      query: 'select * from "huerto"."cosecha"',
      definition: {
        parameters: [],
        columns: inApp.columns.map(({ name, type }) => plainColumn(name, type)),
        references: [],
        summaryOf: null,
      },
    });
    const target = { workspaceId, datasetId: created.id };
    await saveVersion({ db }, owner, { ...target, publish: true });
    const place = await createUserAttribute({ db }, owner, {
      workspaceId,
      key: "parcela",
      type: "text",
    });
    await setAttributeGrant({ db }, owner, {
      workspaceId,
      attributeId: place.id,
      subject: { userId: editor.userId },
      grant: { all: false, values: ["vega-topacio"] },
    });
    await setDatasetAccess({ db }, owner, {
      ...target,
      rows: [{ column: "parcela", attributeId: place.id }],
      columns: [],
    });
    const seen = await asPerson(editor, {
      target: { kind: "dataset", datasetId: created.id, source: "published" },
    });
    const agent = await agentOf(editor);
    const reply = await agent.call("query_dataset", { dataset: created.id });
    expect(reply.data.rows).toEqual(seen.rows);
    expect(reply.data.rows).toHaveLength(2);
    expect(reply.text).not.toContain("loma-amatista");
    // La dueña no tiene ningún valor concedido: su agente tampoco recibe filas.
    const none = await (await agentOf(owner)).call("query_dataset", { dataset: created.id });
    expect(none.data.rows).toEqual([]);
    await setAttributeGrant({ db }, owner, {
      workspaceId,
      attributeId: place.id,
      subject: { userId: owner.userId },
      grant: { all: true },
    });
    const all = await (await agentOf(owner)).call("query_dataset", { dataset: created.id });
    expect(all.data.rows).toHaveLength(6);
  });
});

describe("lo que se lee de la copia guardada de un dataset (ADR 0269)", () => {
  let store: PostgresMaterializationStore;
  let role: string;
  let agent: TestAgent<Data>;
  let saved: SavedDatasetDeps;
  const target = () => ({ workspaceId: world.own.workspaceId, datasetId: world.own.datasetId });
  beforeAll(async () => {
    store = createPostgresMaterializationStore({
      pool: db.$client,
      databaseUrl: t.url,
      roleSecret: new Uint8Array(randomBytes(32)),
      readerPoolMax: 2,
      logger: createLogger({ sink: () => {} }),
    });
    role = (await store.placeOf(savedPlaceOf(world.own.workspaceId))).role;
    const megabytes = 1024 * 1024;
    saved = {
      ...deps.query,
      store,
      ceilings: { maxRows: 1000, maxBytes: 50 * megabytes, workspaceBytes: 100 * megabytes },
      refreshTimeoutMs: 60_000,
    };
    await setSavedDataset(saved, world.own.owner, target(), { ...DEFAULT_SAVED, enabled: true });
    await refreshSavedDataset(saved, world.own.owner, target());
    agent = await connectAgent<Data>(
      { ...deps, query: saved },
      db,
      await world.own.person("admin"),
      "data",
    );
  });
  afterAll(async () => {
    await setSavedDataset(saved, world.own.owner, target(), DEFAULT_SAVED);
    await store.close();
    await db.execute(sql.raw(`drop owned by "${role}"`));
    await db.execute(sql.raw(`drop role "${role}"`));
  });

  it("el nivel de la conexión y las columnas sensibles valen igual, sin tocar la fuente", async () => {
    const { owner, workspaceId, datasetId } = world.own;
    const widget = pageWith(datasetId, by(["parcela"], [sum, count]));
    const grouped = () => agent.call("preview_widget_data", widget);
    const calls = async () => ({
      rows: await agent.call("query_dataset", { dataset: datasetId }),
      figures: await grouped(),
      profile: await agent.call("profile_dataset", { dataset: datasetId }),
    });
    const before = world.source.activity.queries;
    // La persona lee la misma copia y sí ve lo sensible: está guardado, y al agente no le llega.
    const person = await runQuery(saved, owner, workspaceId, {
      target: { kind: "dataset", datasetId, source: "published" },
      params: {},
      origin: "page",
    });
    expect(person.saved).not.toBeNull();
    expect(JSON.stringify(person.rows)).toContain(SENSITIVE[0]);

    const open = await calls();
    expect(open.rows.data.rows).toHaveLength(6);
    expect(open.figures.data.withheldGroups).toBe(0);
    const summary = await (async () => {
      await setLevel(db, world.own, "aggregates");
      return calls();
    })();
    expect(summary.rows.error?.reason).toBe("agent_output_restricted");
    expect(summary.figures.data).toMatchObject({
      rows: [
        ["loma-amatista", "30.75", 3],
        ["vega-topacio", "16.00", 2],
      ],
      withheldGroups: 1,
    });
    expect(summary.profile.text).not.toContain(LONE);
    await setLevel(db, world.own, "structure");
    const closed = await calls();
    for (const reply of Object.values(closed)) {
      expect(reply.error?.reason).toBe("agent_output_restricted");
    }
    for (const { text } of [open, summary, closed].flatMap((each) => Object.values(each))) {
      for (const mark of [...SENSITIVE, ...HIDDEN]) expect(text).not.toContain(mark);
    }
    // El agente sabe que es una copia y de cuándo es.
    const readAt = person.saved?.readAt.toISOString();
    for (const reply of [open.rows, open.figures, open.profile, summary.figures]) {
      expect(reply.data.savedCopy).toEqual({ readAt, late: false });
    }
    expect(world.source.activity.queries).toBe(before);
  });
});

describe("lo que queda escrito", () => {
  it("un error de la fuente no le llega al agente con su texto", async () => {
    const { owner, workspaceId, connectionId } = world.own;
    const broken = await createDataset({ db }, owner, {
      workspaceId,
      connectionId,
      name: "Cosechas rotas",
      query: 'select * from "huerto"."tabla_reservada"',
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    await saveVersion({ db }, owner, { workspaceId, datasetId: broken.id, publish: true });
    const agent = await agentOf(owner);
    for (const tool of ["query_dataset", "profile_dataset"]) {
      const reply = await agent.call(tool, { dataset: broken.id });
      expect(reply.error?.code, tool).toBe("source_error");
      expect(reply.text, tool).not.toContain("tabla_reservada");
    }
  });

  it("ni el registro ni el historial ni la auditoría guardan un valor de una fila", async () => {
    const agent = await agentOf(world.own.owner);
    for (const [tool, input] of attempts(world.own.datasetId, world.own.filteredId).slice(0, 12)) {
      await agent.call(tool, input);
    }
    const stored = await db.execute<{ line: string }>(
      sql`select t::text as line from query_run t union all select t::text from audit_log t`,
    );
    const written = [...lines, ...stored.rows.map((row) => row.line)].join("\n");
    expect(stored.rows.length).toBeGreaterThan(0);
    for (const mark of [...SENSITIVE, ...HIDDEN, "loma-amatista", LONE]) {
      expect(written).not.toContain(mark);
    }
  });
});

describe("las herramientas de borrador de página no dejan salir datos (F2b tarea 7)", () => {
  const protectedMarks = [
    ...SENSITIVE,
    ...HIDDEN,
    LONE,
    "loma-amatista",
    ...DATA_MARKS.data,
    ...DATA_MARKS.elsewhere,
  ];

  it.each(LEVELS)(
    "nivel %s: crear y modificar un borrador sobre el dataset no muestra filas",
    async (level) => {
      await setLevel(db, world.own, level);
      const agent = await connectAgent<Data>(deps, db, await world.own.person("editor"), "drafts");
      const document = pageWith(world.own.datasetId, by(["parcela"])).page;
      const checked = await agent.call("validate_page", { document });
      const made = await agent.call("create_page", { name: `Borrador ${level}`, document });
      expect(made.ok, made.text).toBe(true);
      const pageId = (made.data as unknown as { page: { id: string } }).page.id;
      const changed = await agent.call("change_page", {
        page: pageId,
        base: 1,
        operations: [{ op: "page.set", path: "/title", value: "Otro título" }],
      });
      expect(changed.ok, changed.text).toBe(true);
      for (const { text } of [checked, made, changed]) {
        for (const mark of protectedMarks) expect(text).not.toContain(mark);
      }
    },
    60_000,
  );

  it("quien es de otro espacio no toca las páginas ni los datasets de este", async () => {
    const outsider = await connectAgent<Data>(deps, db, world.far.owner, "drafts");
    const own = await connectAgent<Data>(deps, db, world.own.owner, "drafts");
    const made = await own.call("create_page", {
      name: "Página del espacio propio",
      document: pageWith(world.own.datasetId, by(["parcela"])).page,
    });
    const pageId = (made.data as unknown as { page: { id: string } }).page.id;
    const attempts = [
      await outsider.call("change_page", {
        page: pageId,
        base: 1,
        operations: [{ op: "page.set", path: "/title", value: "Ajeno" }],
      }),
      // Declarar el dataset ajeno en una página propia no abre nada: no existe para esa persona.
      await outsider.call("create_page", {
        name: "Con dataset ajeno",
        document: pageWith(world.own.datasetId, by(["parcela"])).page,
      }),
    ];
    expect(attempts[0]?.error).toMatchObject({ code: "not_found", reason: "unknown_page" });
    for (const { text } of attempts) {
      for (const mark of [...protectedMarks, ...DATA_MARKS.structure]) {
        expect(text).not.toContain(mark);
      }
    }
    const [row] = await db
      .select({ title: pageVersion.document })
      .from(pageVersion)
      .where(eq(pageVersion.pageId, pageId));
    expect(row?.title).toMatchObject({ title: "Tablero de prueba" });
  }, 60_000);
});

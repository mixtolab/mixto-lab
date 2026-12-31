/**
 * A test workspace with real data behind it: a connection to an in-memory source, a published
 * dataset with a sensitive column and another hidden one, and another workspace with its own (ADR
 * 0271). All made up. It is used by the contract suite of the tools that read data and the leak
 * tests.
 */
import { createConnectorRegistry } from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  type MemorySource,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
  SAMPLE_PORT,
} from "@mixto/connectors/testing";
import { type Actor, type AgentSummaryRule, OWNER_ROLE, plainColumn, uuidv7 } from "@mixto/core";
import { connection, type Database, workspace } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import type { ToolHarness, ToolMarks } from "@mixto/tools";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll } from "vitest";
import { createConnection } from "../../connections";
import { setDatasetAccess } from "../../data-access";
import { createDataset, saveVersion } from "../../datasets";
import { ShapeRunner, shapePoolOf } from "../../shape-runner";
import { addMember, insertUser, insertWorkspace, roomy } from "../../test-helpers";
import { compiledWorker, SHAPE_WORKER } from "../../testing/compiled-worker";
import type { AgentToolServices } from "../services";
import { agentServices, type Examples, snapshot } from "./world";

const FAR_PORT = SAMPLE_PORT + 1;

/**
 * The harvest: loma has three rows (30.75 kilos, and one unweighed), vega two (16.00) and cerro
 * just one (99.00). In total, six rows and 145.75 kilos.
 */
const LONE_KILOS = "99.00";
const HARVEST = {
  columns: [
    { name: "parcela", type: "text" as const },
    { name: "kilos", type: "decimal" as const },
    { name: "dia", type: "date" as const },
    { name: "encargado", type: "text" as const },
    { name: "nota", type: "text" as const },
  ],
  rows: [
    ["loma-amatista", "10.50", "2026-03-01", "persona-granate", "apunte-basalto"],
    ["loma-amatista", "20.25", "2026-03-02", "persona-granate", "apunte-basalto"],
    ["loma-amatista", null, "2026-03-02", "persona-cobre", null],
    ["vega-topacio", "7.00", "2026-03-03", "persona-cobre", null],
    ["vega-topacio", "9.00", "2026-03-04", "persona-cobre", null],
    ["cerro-onice", LONE_KILOS, "2026-03-05", "persona-lazuli", "apunte-basalto"],
  ],
};
const FAR_ROWS = [["llano-remoto", "1.00", "2026-01-01", "persona-remota", "apunte-remoto"]];
export const SENSITIVE = ["persona-granate", "persona-cobre", "persona-lazuli"];
export const HIDDEN = ["apunte-basalto"];
export const LONE = "cerro-onice";

export const DATA_MARKS: ToolMarks = {
  structure: ["Bodega violeta", "Cosechas almendra"],
  data: ["loma-amatista"],
  masked: SENSITIVE,
  hidden: HIDDEN,
  elsewhere: FAR_ROWS.flat().filter((text) => text.includes("remot")),
};

/** What a read does write: the history of what was queried, the turns and the cache. */
const WRITTEN_BY_READING = new Set(["query_run", "query_slot", "query_person_lock", "cache_entry"]);

const table = (rows: (string | null)[][], batchDelayMs?: number) => ({
  path: ["huerto", "cosecha"],
  kind: "table" as const,
  columns: HARVEST.columns,
  rows,
  ...(batchDelayMs === undefined ? {} : { batchDelayMs }),
});

export interface DataSpace {
  readonly workspaceId: string;
  readonly connectionId: string;
  /** All the rows, without parameters. */
  readonly datasetId: string;
  /** Those of one plot: `{ parcela }`, mandatory. */
  readonly filteredId: string;
  readonly unpublishedId: string;
  /** Sees the sensitive data in the app. */
  readonly owner: Actor;
  person(role: string): Promise<Actor>;
}

export interface DataWorld {
  readonly db: Database;
  readonly services: AgentToolServices;
  readonly source: MemorySource;
  readonly own: DataSpace;
  readonly far: DataSpace;
  /** The same services with the source held until cut. */
  held(): { services: AgentToolServices; started: Promise<void>; running(): Promise<number> };
}

/** The services of a tool over these sources, with whatever cache is passed. */
export function servicesOver(
  db: Database,
  sources: readonly MemorySource[],
  runner: ShapeRunner,
): AgentToolServices {
  const base = agentServices(db);
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector(sources));
  return { ...base, connectors: registry, query: { ...base.query, registry }, runner };
}

async function seed(
  db: Database,
  services: AgentToolServices,
  names: { space: string; connection: string; dataset: string },
  port: number,
): Promise<DataSpace> {
  const workspaceId = await insertWorkspace(db, `e-${uuidv7().slice(-12)}`, "XTS");
  await db.update(workspace).set({ name: names.space }).where(eq(workspace.id, workspaceId));
  const person = async (role: string) => {
    const user = await insertUser(db, `${role}-${uuidv7()}@ejemplo.test`, role);
    return addMember(db, workspaceId, user.id, role);
  };
  const owner = await person(OWNER_ROLE);
  const source = await createConnection(roomy(services.query), owner, {
    workspaceId,
    name: names.connection,
    connectorId: "memory-sql",
    config: { host: SAMPLE_HOST, port, user: "lectora", password: SAMPLE_PASSWORD },
  });
  const columns = HARVEST.columns.map(({ name, type }) => plainColumn(name, type));
  const add = async (name: string, where: string, publish: boolean) => {
    const created = await createDataset({ db }, owner, {
      workspaceId,
      connectionId: source.id,
      name,
      query: `select * from "huerto"."cosecha"${where}`,
      definition: {
        parameters:
          where === ""
            ? []
            : [
                {
                  name: "parcela",
                  label: null,
                  type: "text",
                  required: true,
                  default: null,
                  validation: { minLength: null, maxLength: null },
                },
              ],
        columns,
        references: [],
        summaryOf: null,
      },
    });
    const target = { workspaceId, datasetId: created.id };
    if (publish) await saveVersion({ db }, owner, { ...target, publish: true });
    await setDatasetAccess({ db }, owner, {
      ...target,
      rows: [],
      columns: [
        { column: "encargado", class: "sensitive" },
        { column: "nota", class: "hidden" },
      ],
    });
    return created.id;
  };
  return {
    workspaceId,
    connectionId: source.id,
    datasetId: await add(names.dataset, "", true),
    filteredId: await add(`${names.dataset} por parcela`, ' where "parcela" = {{parcela}}', true),
    unpublishedId: await add(`${names.dataset} nuevas`, "", false),
    owner,
    person,
  };
}

/** `loneKilos` changes what the only row of `LONE` weighs, and nothing else. */
export async function seedData(
  db: Database,
  runner: ShapeRunner,
  loneKilos = LONE_KILOS,
): Promise<DataWorld> {
  const rows = HARVEST.rows.map((row) =>
    row.map((cell) => (cell === LONE_KILOS ? loneKilos : cell)),
  );
  const farSource = createSampleSource({ port: FAR_PORT, tables: [table(FAR_ROWS)] });
  const source = createSampleSource({ port: SAMPLE_PORT, tables: [table(rows)] });
  const services = servicesOver(db, [source, farSource], runner);
  const own = await seed(
    db,
    services,
    { space: "Huerto turquesa", connection: "Bodega violeta", dataset: "Cosechas almendra" },
    SAMPLE_PORT,
  );
  const far = await seed(
    db,
    services,
    { space: "Cuaderno lejano", connection: "Fuente lejana", dataset: "Datos lejanos" },
    FAR_PORT,
  );
  return {
    db,
    services,
    source,
    own,
    far,
    held() {
      // More than any test: it only ends if it is cut.
      const slow = createSampleSource({
        port: SAMPLE_PORT,
        tables: [table(rows, 3_600_000)],
      });
      const started = new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (slow.activity.running === 0) return;
          clearInterval(timer);
          resolve();
        }, 5);
      });
      return {
        services: servicesOver(db, [slow, farSource], runner),
        started,
        running: async () => slow.activity.running,
      };
    },
  };
}

const BOX = { x: 0, y: 0, w: 12, h: 4 };

/** A page with a single widget over a dataset, to test its data. */
export function pageWith(
  datasetId: string,
  widget: {
    type?: string;
    slots: Readonly<Record<string, readonly string[]>>;
    shape?: Readonly<Record<string, unknown>>;
    params?: Readonly<Record<string, unknown>>;
    extra?: Readonly<Record<string, unknown>>;
    compare?: Readonly<Record<string, unknown>>;
    options?: Readonly<Record<string, unknown>>;
  },
  variables: Readonly<Record<string, unknown>> = {},
) {
  const { type = "table", params = {}, options = {}, ...data } = widget;
  return {
    page: {
      schemaVersion: 3,
      title: "Tablero de prueba",
      datasets: { cosecha: { id: datasetId } },
      models: {},
      variables,
      widgets: [
        {
          id: "w1",
          type,
          typeVersion: 1,
          layout: { phone: BOX, tablet: BOX, desktop: BOX },
          options,
          data: { dataset: "cosecha", params, ...data },
        },
      ],
    },
    widget: "w1",
  };
}

/** What an agent of that connection receives. */
export async function setLevel(
  db: Database,
  { connectionId }: DataSpace,
  level: "structure" | "aggregates" | "rows" | null,
): Promise<void> {
  await db.update(connection).set({ agentOutput: level }).where(eq(connection.id, connectionId));
}

/** What counts as a summarized figure on that connection. */
export async function setSummary(
  db: Database,
  { connectionId }: DataSpace,
  { minRows, extremes }: AgentSummaryRule,
): Promise<void> {
  await db
    .update(connection)
    .set({ agentMinRows: minRows, agentExtremes: extremes })
    .where(eq(connection.id, connectionId));
}

/** A group of threads for the shapes, already compiled. It is called on loading the test file. */
export async function testShapeRunner(): Promise<ShapeRunner> {
  const workerOptions = await compiledWorker(SHAPE_WORKER);
  return new ShapeRunner({ ...shapePoolOf({ INSTALLATION_SIZE: "small" }), workerOptions });
}

/**
 * The contract suite harness for a tool that reads data. The person is the owner: they see the
 * sensitive data in the app, and their agent does not.
 */
export function dataHarness(
  runner: ShapeRunner,
  examples: (ids: { own: DataSpace; far: DataSpace }) => Examples & { held: unknown },
): ToolHarness<AgentToolServices> {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await runner.close();
    await test?.drop();
  });
  return {
    async world() {
      const world = await seedData(test.db, runner);
      const { good, bad, held } = examples(world);
      return {
        services: world.services,
        person: world.own.owner,
        outsider: world.far.owner,
        good,
        bad,
        marks: DATA_MARKS,
        held: { input: held, ...world.held() },
        snapshot: () => snapshot(test.db, world.own.workspaceId, WRITTEN_BY_READING),
        async close() {},
      };
    },
  };
}

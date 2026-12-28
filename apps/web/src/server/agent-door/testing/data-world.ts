/**
 * Un espacio de prueba con datos de verdad detrás: una conexión a una fuente en memoria, un dataset
 * publicado con una columna sensible y otra oculta, y otro espacio con el suyo (ADR 0271). Todo
 * inventado. Lo usan la suite de contrato de las herramientas que leen datos y las pruebas de fuga.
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
 * La cosecha: loma tiene tres filas (30.75 kilos, y una sin pesar), vega dos (16.00) y cerro una
 * sola (99.00). En total, seis filas y 145.75 kilos.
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

/** Lo que una lectura sí escribe: el historial de lo consultado, los turnos y la caché. */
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
  /** Todas las filas, sin parámetros. */
  readonly datasetId: string;
  /** Las de una parcela: `{ parcela }`, obligatorio. */
  readonly filteredId: string;
  readonly unpublishedId: string;
  /** Ve los datos sensibles en la app. */
  readonly owner: Actor;
  person(role: string): Promise<Actor>;
}

export interface DataWorld {
  readonly db: Database;
  readonly services: AgentToolServices;
  readonly source: MemorySource;
  readonly own: DataSpace;
  readonly far: DataSpace;
  /** Los mismos servicios con la fuente retenida hasta que la cortan. */
  held(): { services: AgentToolServices; started: Promise<void>; running(): Promise<number> };
}

/** Los servicios de una herramienta sobre estas fuentes, con la caché que se le pase. */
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

/** `loneKilos` cambia lo que pesa la única fila de `LONE`, y nada más. */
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
      // Más que cualquier prueba: solo termina si la cortan.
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

/** Una página con un solo widget sobre un dataset, para probar sus datos. */
export function pageWith(
  datasetId: string,
  widget: {
    type?: string;
    slots: Readonly<Record<string, readonly string[]>>;
    shape?: Readonly<Record<string, unknown>>;
    params?: Readonly<Record<string, unknown>>;
    extra?: Readonly<Record<string, unknown>>;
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

/** Lo que un agente de esa conexión recibe. */
export async function setLevel(
  db: Database,
  { connectionId }: DataSpace,
  level: "structure" | "aggregates" | "rows" | null,
): Promise<void> {
  await db.update(connection).set({ agentOutput: level }).where(eq(connection.id, connectionId));
}

/** Qué cuenta como cifra resumida en esa conexión. */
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

/** Un grupo de hilos para las formas, ya compilado. Se llama al cargar el archivo de pruebas. */
export async function testShapeRunner(): Promise<ShapeRunner> {
  const workerOptions = await compiledWorker(SHAPE_WORKER);
  return new ShapeRunner({ ...shapePoolOf({ INSTALLATION_SIZE: "small" }), workerOptions });
}

/**
 * El arnés de la suite de contrato para una herramienta que lee datos. La persona es la dueña: ve
 * los datos sensibles en la app, y su agente no.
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

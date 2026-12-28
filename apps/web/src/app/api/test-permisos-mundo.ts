/**
 * El mundo de la prueba de permisos por ruta (`permisos.test.ts`, ADR 0136): dos espacios con lo
 * mismo adentro, las personas de cada caso y cómo se llama a una ruta como lo haría la app. Todo
 * se arma con los servicios de verdad sobre la base de prueba; los nombres, los pedidos y las
 * personas son inventados.
 */
import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type ConnectorManifest,
  cursorFromBatches,
  defineConnector,
  testReport,
} from "@mixto/connectors";
import { SAMPLE_HOST, SAMPLE_PASSWORD } from "@mixto/connectors/testing";
import { type Actor, OWNER_ROLE, type Permission, uuidv7 } from "@mixto/core";
import type { Database } from "@mixto/db";
import { sql } from "drizzle-orm";
import { refreshCatalog } from "@/server/catalog";
import { createComparisonRule } from "@/server/comparison-rules";
import { createConnection } from "@/server/connections";
import { getConnectionDeps } from "@/server/connectors";
import { getDataModelDeps } from "@/server/data-model-api";
import {
  createDataModel,
  openDataModelDraft,
  saveDataModelDraft,
  saveDataModelVersion,
} from "@/server/data-models";
import { getDatasetDeps } from "@/server/dataset-api";
import { createDataset, openDraft, saveDraft, saveVersion } from "@/server/datasets";
import { getFileDeps, getResourceDeps } from "@/server/file-deps";
import { completeUpload, loadUpload, putPart, startUpload } from "@/server/files";
import { getPageDeps } from "@/server/page-api";
import { createPage, publishPageVersion, savePageVersion } from "@/server/pages";
import { submitQueryJob } from "@/server/query-jobs";
import { getQueryJobDeps, getSavedDatasetDeps } from "@/server/query-run-deps";
import { loadResource } from "@/server/resource-load";
import { DEFAULT_SAVED, setSavedDataset } from "@/server/saved-datasets";
import { addMember, insertUser, insertWorkspace } from "@/server/test-helpers";
import { HTTP_METHODS, type HttpMethod } from "./permisos";

// ── Lo que la prueba cambia en la app ──────────────────────────────────────────────────

/**
 * Lo que las sustituciones de la prueba leen: quién pide (la sesión) y qué permisos trae cada rol
 * de prueba. Los roles de fábrica no se tocan; un rol de prueba es una clave guardada en la fila
 * de miembro de verdad, con la lista de permisos que el caso necesita (en F4 lo harán los roles a
 * medida).
 */
export interface HarnessState {
  userId: string | null;
  readonly roles: Map<string, readonly Permission[]>;
}

// ── Las rutas en el disco ──────────────────────────────────────────────────────────────

export type RouteHandler = (
  request: Request,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

export interface FoundRoute {
  /** La carpeta desde `src/app`, con `/`: `api/w/[slug]/datasets`. */
  readonly route: string;
  readonly methods: ReadonlyMap<HttpMethod, RouteHandler>;
}

const isHandler = (value: unknown): value is RouteHandler => typeof value === "function";

const ROUTE_FILE = /^route\.(ts|tsx|js|jsx|mjs)$/;

async function routeFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return routeFiles(full);
      return ROUTE_FILE.test(entry.name) ? [full] : [];
    }),
  );
  return nested.flat().sort();
}

/**
 * Todas las rutas de `src/app`, con los métodos que exporta cada una de verdad: se importa el
 * módulo, no se lee su texto.
 */
export async function discoverRoutes(appDir: string): Promise<FoundRoute[]> {
  const found: FoundRoute[] = [];
  for (const file of await routeFiles(appDir)) {
    const route = relative(appDir, file).split(sep).slice(0, -1).join("/");
    const module: Record<string, unknown> = await import(
      /* @vite-ignore */ pathToFileURL(file).href
    );
    const methods = new Map<HttpMethod, RouteHandler>();
    for (const method of HTTP_METHODS) {
      const handler = module[method];
      if (isHandler(handler)) methods.set(method, handler);
    }
    found.push({ route, methods });
  }
  return found;
}

// ── Una fuente de recursos de prueba ───────────────────────────────────────────────────

export const RESOURCE_CONNECTOR_ID = "recurso-de-prueba";

/**
 * Un conector de recursos inventado: devuelve una fila con la etiqueta de su conexión. Así, si la
 * vista previa o la carga de un espacio leyera la conexión de otro, la marca de ese otro saldría.
 */
export function createResourceTestConnector() {
  return defineConnector({
    manifest: {
      contract: 3,
      id: RESOURCE_CONNECTOR_ID,
      version: "1.0.0",
      name: { en: "Test resource", es: "Recurso de prueba" },
      family: "api",
      settingsVersion: 1,
      config: {
        fields: [
          { key: "etiqueta", kind: "text", label: { en: "Label", es: "Etiqueta" }, required: true },
        ],
      },
      resource: {
        fields: [{ key: "ruta", kind: "text", label: { en: "Path", es: "Ruta" }, required: false }],
      },
      capabilities: ["cancel", "streaming"],
      requirements: [],
    } as const satisfies ConnectorManifest,
    async test() {
      return testReport([{ step: "read", status: "passed" }], { writeAccess: "not_detected" });
    },
    async open(config) {
      const label = String(config.etiqueta);
      return {
        async read() {
          const columns = [
            { name: "id", type: "integer" },
            { name: "nota", type: "text" },
          ] as const;
          return cursorFromBatches(columns, [[[1, label]]]);
        },
        async close() {},
      };
    },
  });
}

// ── Los objetos de un espacio ──────────────────────────────────────────────────────────

/** Los objetos de un espacio que una ruta puede nombrar, por la parte de la dirección o del cuerpo. */
export const ID_KEYS = [
  "connectionId",
  "spareConnectionId",
  "datasetId",
  "savedDatasetId",
  "versionId",
  "unpublishedVersionId",
  "filesConnectionId",
  "uploadId",
  "completedUploadId",
  "tableId",
  "resourceConnectionId",
  "resourceTableId",
  "jobId",
  "draftRevision",
  "pageId",
  "pageVersionId",
  "unpublishedPageVersionId",
  "pageBaseNumber",
  "pageName",
  "pageFolder",
  "comparisonRuleId",
  "comparisonRuleRevision",
  "modelId",
  "modelVersionId",
  "unpublishedModelVersionId",
  "modelDraftRevision",
] as const;
export type IdKey = (typeof ID_KEYS)[number];
export type Ids = Readonly<Record<IdKey, string>>;

/**
 * Los objetos que son de una persona y no del espacio: una consulta larga solo la ve quien la
 * pidió, y cada persona edita su propio borrador. Para cada persona de un caso se arma lo suyo.
 */
const PERSONAL_KEYS: readonly IdKey[] = ["jobId", "draftRevision", "modelDraftRevision"];

/**
 * Lo que no es un id sino un valor (la revisión del borrador propio): no se cruza con el del otro
 * espacio ni se busca en las respuestas, porque un número corto sale en cualquier texto.
 */
export const VALUE_KEYS: readonly IdKey[] = [
  "draftRevision",
  "pageBaseNumber",
  "pageName",
  "pageFolder",
  "comparisonRuleRevision",
  "modelDraftRevision",
];

const isIdKey = (key: string | symbol): key is IdKey =>
  typeof key === "string" && (ID_KEYS as readonly string[]).includes(key);

/**
 * Qué objetos nombra una receta: se la corre una vez con unos ids que anotan cuáles se leen. Así
 * se arma lo que hace falta y se cruza cada uno con el del otro espacio.
 */
export function idsUsedBy(build: (ids: Ids) => unknown): IdKey[] {
  const used = new Set<IdKey>();
  const recorder = new Proxy<Ids>({} as Ids, {
    get(_target, key) {
      if (!isIdKey(key)) {
        throw new Error(`La receta pide un id que el mundo no tiene: ${String(key)}`);
      }
      used.add(key);
      return uuidv7();
    },
  });
  build(recorder);
  return ID_KEYS.filter((key) => used.has(key));
}

/** El archivo que se sube: siempre del mismo largo, con la marca del espacio adentro. */
export function csvOf(mark: string): Uint8Array {
  return new TextEncoder().encode(`id,nota\n1,${mark}\n2,${mark}\n`);
}
/** Un trozo que vale como el único trozo del archivo de cualquier espacio. */
export const UPLOAD_PART = csvOf(`marca-${uuidv7()}`);

export interface Workspace {
  readonly slug: string;
  readonly workspaceId: string;
  readonly owner: Actor;
  readonly ids: Ids;
  /** Textos que solo existen en este espacio: si salen en una respuesta de otro, se filtró. */
  readonly marks: readonly string[];
}

const SAMPLE_CONFIG = {
  host: SAMPLE_HOST,
  port: 7000,
  user: "lectora",
  password: SAMPLE_PASSWORD,
};
const SAMPLE_QUERY = 'select * from "tienda"."pedidos"';

async function uploaded(
  owner: Actor,
  target: { workspaceId: string; connectionId: string },
  mark: string,
  complete: boolean,
): Promise<string> {
  const deps = getFileDeps();
  const bytes = csvOf(mark);
  const { upload } = await startUpload(deps, owner, {
    ...target,
    fileName: `ventas-${mark}.csv`,
    size: bytes.byteLength,
  });
  for (let index = 0; index < upload.partCount; index += 1) {
    const from = index * upload.partSize;
    await putPart(deps, owner, {
      ...target,
      uploadId: upload.id,
      index,
      body: bytes.subarray(from, Math.min(bytes.byteLength, from + upload.partSize)),
    });
  }
  if (complete) await completeUpload(deps, owner, { ...target, uploadId: upload.id });
  return upload.id;
}

/** Una consulta larga de esta persona. */
export async function jobOf(actor: Actor, workspaceId: string, connectionId: string) {
  const job = await submitQueryJob(getQueryJobDeps(), actor, workspaceId, {
    target: { kind: "ad_hoc", connectionId, text: SAMPLE_QUERY, parameters: [] },
    params: {},
    origin: "editor",
  });
  return job.jobId;
}

/**
 * El borrador de esta persona, con cambios desde la última versión. Devuelve su revisión: la que
 * tiene a la vista quien edita.
 */
async function draftWithChanges(
  actor: Actor,
  target: { workspaceId: string; datasetId: string },
): Promise<number> {
  const deps = getDatasetDeps();
  const draft = await openDraft(deps, actor, target);
  const saved = await saveDraft(deps, actor, {
    ...target,
    query: 'select "id", "cliente" from "tienda"."pedidos"',
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
    expectedRevision: draft.revision,
  });
  return saved.revision;
}

/** Un modelo de datos sobre ese dataset, con una sola medida que lleva la marca. */
export const modelDocumentOf = (datasetId: string, description: string) => ({
  schemaVersion: 1,
  tables: { pedidos: { datasetId, kind: "rows" } },
  relations: {},
  dimensions: {},
  hierarchies: {},
  measures: {
    pedidos: {
      table: "pedidos",
      description,
      value: { kind: "aggregate", agg: "count_rows" },
    },
  },
  openTables: [],
});

/** Como `draftWithChanges`, para el borrador de un modelo. */
async function modelDraftWithChanges(
  actor: Actor,
  target: { workspaceId: string; modelId: string },
  datasetId: string,
  description: string,
): Promise<number> {
  const deps = getDataModelDeps();
  const draft = await openDataModelDraft(deps, actor, target);
  const saved = await saveDataModelDraft(deps, actor, {
    ...target,
    document: modelDocumentOf(datasetId, description),
    expectedRevision: draft.revision,
  });
  return saved.revision;
}

/** Los grupos que se arman solo si la receta nombra alguno de sus objetos: son los que más pesan. */
const FILE_KEYS: readonly IdKey[] = [
  "filesConnectionId",
  "uploadId",
  "completedUploadId",
  "tableId",
];
const RESOURCE_KEYS: readonly IdKey[] = ["resourceConnectionId", "resourceTableId"];

/**
 * Arma un espacio con su propietaria y lo que la receta nombra, con los servicios de verdad. Las
 * conexiones, el catálogo y el dataset con sus versiones van siempre: así una lista que no filtra
 * por el espacio trae algo del otro y se ve. Los archivos, los recursos y la consulta larga (con su
 * ejecución en el historial) van solo si la receta nombra alguno de los suyos. Cada nombre y cada
 * dato lleva una marca propia del espacio. Lo que no se arma queda con un id que no existe.
 */
export async function buildWorkspace(db: Database, needs: readonly IdKey[]): Promise<Workspace> {
  const wants = (group: readonly IdKey[]) => group.some((key) => needs.includes(key));
  const mark = `marca-${uuidv7()}`;
  const slug = `esp-${uuidv7().slice(-12)}`;
  const workspaceId = await insertWorkspace(db, slug, "XTS");
  const ownerUser = await insertUser(db, `duena-${uuidv7()}@ejemplo.test`, `Dueña ${mark}`);
  const owner = await addMember(db, workspaceId, ownerUser.id, OWNER_ROLE);
  const connect = async (name: string, connectorId: string, config: Record<string, unknown>) =>
    (
      await createConnection(getConnectionDeps(), owner, {
        workspaceId,
        name: `${name} ${mark}`,
        connectorId,
        config,
      })
    ).id;

  const connectionId = await connect("Tienda", "memory-sql", SAMPLE_CONFIG);
  const spareConnectionId = await connect("Tienda sin datasets", "memory-sql", SAMPLE_CONFIG);
  await refreshCatalog(getConnectionDeps(), owner, { workspaceId, connectionId });

  const deps = getDatasetDeps();
  const created = await createDataset(deps, owner, {
    workspaceId,
    connectionId,
    name: `Ventas ${mark}`,
    description: `Descripción ${mark}`,
    folder: `Carpeta ${mark}`,
    query: SAMPLE_QUERY,
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
  });
  const target = { workspaceId, datasetId: created.id };
  const first = await saveVersion(deps, owner, {
    ...target,
    note: `Primera ${mark}`,
    publish: true,
  });
  const draft = await openDraft(deps, owner, target);
  const changed = await saveDraft(deps, owner, {
    ...target,
    query: 'select * from "tienda"."clientes"',
    definition: { parameters: [], columns: [], references: [], summaryOf: null },
    expectedRevision: draft.revision,
  });
  const second = await saveVersion(deps, owner, {
    ...target,
    note: `Segunda ${mark}`,
    expectedRevision: changed.revision,
  });
  const ownDraft = await draftWithChanges(owner, target);

  // Una página con una versión publicada y otra sin publicar, las dos con la marca del espacio.
  const pageDeps = getPageDeps();
  const pageDocumentOf = (title: string) => ({
    schemaVersion: 1,
    title: `${title} ${mark}`,
    datasets: { ventas: { id: created.id } },
    variables: {},
    widgets: [],
  });
  const madePage = await createPage(pageDeps, owner, {
    workspaceId,
    name: `Tablero ${mark}`,
    slug: `tablero-${uuidv7().slice(-12)}`,
    folder: `Carpeta ${mark}`,
    document: pageDocumentOf("Publicada"),
    note: `Primera ${mark}`,
  });
  const pageTarget = { workspaceId, pageId: madePage.page.id };
  await publishPageVersion(pageDeps, owner, { ...pageTarget, versionId: madePage.version.id });
  const nextPageVersion = await savePageVersion(pageDeps, owner, {
    ...pageTarget,
    document: pageDocumentOf("Borrador"),
    note: `Segunda ${mark}`,
    baseNumber: 1,
  });

  // Una regla de comparación. Su nombre no admite la marca (lleva guiones): tiene la suya, que
  // también cuenta como marca del espacio.
  const ruleMark = `regla_${uuidv7().slice(-12)}`;
  const madeRule = await createComparisonRule({ db }, owner, {
    workspaceId,
    name: ruleMark,
    alignment: { kind: "shift", amount: 52, unit: "week" },
  });

  // Un modelo de datos con una versión publicada y otra sin publicar.
  const modelDeps = getDataModelDeps();
  const madeModel = await createDataModel(modelDeps, owner, {
    workspaceId,
    name: `Modelo ${mark}`,
  });
  const modelTarget = { workspaceId, modelId: madeModel.id };
  await modelDraftWithChanges(owner, modelTarget, created.id, `Primera ${mark}`);
  const firstModel = await saveDataModelVersion(modelDeps, owner, {
    ...modelTarget,
    note: `Primera ${mark}`,
    publish: true,
  });
  await modelDraftWithChanges(owner, modelTarget, created.id, `Segunda ${mark}`);
  const secondModel = await saveDataModelVersion(modelDeps, owner, {
    ...modelTarget,
    note: `Segunda ${mark}`,
  });
  const ownModelDraft = await modelDraftWithChanges(
    owner,
    modelTarget,
    created.id,
    `Borrador ${mark}`,
  );

  const absent = () => uuidv7();
  const ids: Record<IdKey, string> = {
    connectionId,
    spareConnectionId,
    datasetId: created.id,
    savedDatasetId: absent(),
    versionId: first.version.id,
    unpublishedVersionId: second.version.id,
    draftRevision: String(ownDraft),
    pageId: madePage.page.id,
    pageVersionId: madePage.version.id,
    unpublishedPageVersionId: nextPageVersion.version.id,
    pageBaseNumber: String(nextPageVersion.version.number),
    pageName: madePage.page.name,
    pageFolder: madePage.page.folder ?? "",
    comparisonRuleId: madeRule.id,
    comparisonRuleRevision: String(madeRule.revision),
    modelId: madeModel.id,
    modelVersionId: firstModel.version.id,
    unpublishedModelVersionId: secondModel.version.id,
    modelDraftRevision: String(ownModelDraft),
    filesConnectionId: absent(),
    uploadId: absent(),
    completedUploadId: absent(),
    tableId: absent(),
    resourceConnectionId: absent(),
    resourceTableId: absent(),
    jobId: absent(),
  };
  if (wants(FILE_KEYS)) {
    const filesConnectionId = await connect("Archivos", "files", {});
    const files = { workspaceId, connectionId: filesConnectionId };
    ids.filesConnectionId = filesConnectionId;
    ids.uploadId = await uploaded(owner, files, mark, false);
    ids.completedUploadId = await uploaded(owner, files, mark, true);
    const table = await loadUpload(getFileDeps(), owner, {
      ...files,
      uploadId: await uploaded(owner, files, mark, true),
      table: "ventas",
      options: {},
      typeOverrides: {},
    });
    ids.tableId = table.id;
  }
  if (wants(RESOURCE_KEYS)) {
    const resourceConnectionId = await connect("Recurso", RESOURCE_CONNECTOR_ID, {
      etiqueta: mark,
    });
    ids.resourceConnectionId = resourceConnectionId;
    ids.resourceTableId = (
      await loadResource(getResourceDeps(), owner, {
        workspaceId,
        connectionId: resourceConnectionId,
        table: "recurso",
        options: {},
        typeOverrides: {},
      })
    ).id;
  }
  // Otro dataset, en modo guardado: es el que se puede refrescar.
  if (wants(["savedDatasetId"])) {
    const guarded = await createDataset(deps, owner, {
      workspaceId,
      connectionId,
      name: `Ventas guardadas ${mark}`,
      query: SAMPLE_QUERY,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    });
    const savedTarget = { workspaceId, datasetId: guarded.id };
    await saveVersion(deps, owner, { ...savedTarget, publish: true });
    await setSavedDataset(getSavedDatasetDeps(), owner, savedTarget, {
      ...DEFAULT_SAVED,
      enabled: true,
    });
    ids.savedDatasetId = guarded.id;
  }
  // La consulta larga de la dueña corre en el proceso y deja su ejecución en el historial.
  if (wants(["jobId"])) ids.jobId = await jobOf(owner, workspaceId, connectionId);
  return { slug, workspaceId, owner, ids, marks: [mark, ruleMark] };
}

/**
 * Una persona del espacio con un rol de prueba que trae exactamente estos permisos, y sus objetos
 * propios. Los suyos se piden mientras su rol todavía puede pedirlos (como quien perdió un permiso
 * después de pedir una consulta larga); después su rol queda con lo que dice el caso.
 */
export async function personWith(
  db: Database,
  state: HarnessState,
  home: Workspace,
  permissions: readonly Permission[],
  used: readonly IdKey[],
): Promise<{ actor: Actor; ids: Ids }> {
  const role = `prueba-${uuidv7()}`;
  state.roles.set(role, Object.freeze(["query.edit"] satisfies Permission[]));
  const person = await insertUser(db, `persona-${uuidv7()}@ejemplo.test`, "Persona de prueba");
  const actor = await addMember(db, home.workspaceId, person.id, role);
  const personal: Partial<Record<IdKey, string>> = {};
  for (const key of PERSONAL_KEYS.filter((k) => used.includes(k))) {
    if (key === "jobId") {
      personal.jobId = await jobOf(actor, home.workspaceId, home.ids.connectionId);
    } else if (key === "modelDraftRevision") {
      const target = { workspaceId: home.workspaceId, modelId: home.ids.modelId };
      personal.modelDraftRevision = String(
        await modelDraftWithChanges(actor, target, home.ids.datasetId, "Borrador de la persona"),
      );
    } else {
      const target = { workspaceId: home.workspaceId, datasetId: home.ids.datasetId };
      personal.draftRevision = String(await draftWithChanges(actor, target));
    }
  }
  state.roles.set(role, Object.freeze([...permissions]));
  return { actor, ids: { ...home.ids, ...personal } };
}

// ── Lo que no debe cambiar ─────────────────────────────────────────────────────────────

/**
 * Tablas con `workspace_id` que un pedido rechazado sí puede escribir, y por qué. Todo lo demás de
 * un espacio queda igual después de un rechazo. Un pedido hecho en otro espacio no escribe ni en
 * estas.
 */
export const LOG_TABLES: Readonly<Record<string, string>> = {
  audit_log: "la auditoría anota también lo que se negó",
  query_run: "el historial anota un intento rechazado de SQL libre (ADR 0032)",
};

/**
 * Lo guardado de un espacio, tabla por tabla (todas las que tienen `workspace_id`, también las de
 * registro), para ver si un pedido lo cambió.
 */
export async function snapshot(db: Database, workspaceId: string): Promise<Map<string, string>> {
  const tables = await db.execute<{ table_name: string }>(sql`
    select table_name from information_schema.columns
    where table_schema = 'public' and column_name = 'workspace_id'
    order by table_name`);
  const result = new Map<string, string>();
  for (const { table_name: table } of tables.rows) {
    const rows = await db.execute<{ row: string }>(sql`
      select to_jsonb(t)::text as row from ${sql.identifier(table)} t
      where t.workspace_id = ${workspaceId} order by 1`);
    result.set(table, rows.rows.map((r) => r.row).join("\n"));
  }
  const own = await db.execute<{ row: string }>(
    sql`select to_jsonb(w)::text as row from workspace w where w.id = ${workspaceId}`,
  );
  result.set("workspace", own.rows.map((r) => r.row).join("\n"));
  return result;
}

/** Las tablas que cambiaron entre dos fotos, sin contar las de `ignore`. */
export function changedTables(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
  ignore: Readonly<Record<string, string>> = {},
): string[] {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names]
    .filter((name) => !Object.hasOwn(ignore, name) && before.get(name) !== after.get(name))
    .sort();
}

// ── Llamar a una ruta ──────────────────────────────────────────────────────────────────

/** Lo que una receta pide: las partes de la dirección, lo de `?` y el cuerpo. */
export interface RouteCall {
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>>;
  /** JSON, o bytes tal cual. */
  readonly body?: unknown;
}

export interface Answer {
  readonly status: number;
  readonly text: string;
}

/** Llama a la ruta como lo hace el marco: con la petición y las partes de la dirección. */
export async function callRoute(
  handler: RouteHandler,
  route: string,
  method: HttpMethod,
  slug: string,
  call: RouteCall,
): Promise<Answer> {
  const params: Record<string, string> = { slug, ...call.params };
  const path = route.replace(/\[([^\]]+)\]/g, (_whole, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`La receta de ${route} no da la parte [${name}]`);
    return encodeURIComponent(value);
  });
  const url = new URL(`http://mixto.test/${path}`);
  for (const [key, value] of Object.entries(call.query ?? {})) url.searchParams.set(key, value);
  const init: RequestInit = { method };
  if (call.body instanceof Uint8Array) {
    // Una copia propia: el cuerpo de una petición es un `ArrayBuffer` que no se comparte.
    init.body = call.body.slice();
    init.headers = { "content-type": "application/octet-stream" };
  } else if (call.body !== undefined) {
    init.body = JSON.stringify(call.body);
    init.headers = { "content-type": "application/json" };
  }
  const response = await handler(new Request(url, init), { params: Promise.resolve(params) });
  // Se lee entera, también la que responde por partes: así termina lo que la ruta empezó.
  return { status: response.status, text: await response.text() };
}

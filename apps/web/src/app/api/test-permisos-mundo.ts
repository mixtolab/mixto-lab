/**
 * The world of the per-route permission test (`permisos.test.ts`, ADR 0136): two workspaces with
 * the same inside, the people of each case and how a route is called as the app would. Everything
 * is built with the real services over the test database; the names, requests and people are made
 * up.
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
import { getDataRequestDeps } from "@/server/data-request-api";
import { createDataRequest } from "@/server/data-requests";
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

// ── What the test changes in the app ───────────────────────────────────────────────────

/**
 * What the test replacements read: who asks (the session) and which permissions each test role
 * brings. The factory roles are not touched; a test role is a key saved in the real member row,
 * with the permission list the case needs (in F4 the custom roles will do it).
 */
export interface HarnessState {
  userId: string | null;
  readonly roles: Map<string, readonly Permission[]>;
}

// ── The routes on disk ─────────────────────────────────────────────────────────────────

export type RouteHandler = (
  request: Request,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

export interface FoundRoute {
  /** The folder from `src/app`, with `/`: `api/w/[slug]/datasets`. */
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
 * All routes of `src/app`, with the methods each one really exports: the module is imported, its
 * text is not read.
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

// ── A test resource source ─────────────────────────────────────────────────────────────

export const RESOURCE_CONNECTOR_ID = "recurso-de-prueba";

/**
 * A made-up resource connector: it returns a row with the label of its connection. That way, if the
 * preview or the load of a workspace read another's connection, that other one's placeholder would
 * come out.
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

// ── The objects of a workspace ─────────────────────────────────────────────────────────

/** The objects of a workspace a route can name, by the part of the address or of the body. */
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
  "dataRequestId",
] as const;
export type IdKey = (typeof ID_KEYS)[number];
export type Ids = Readonly<Record<IdKey, string>>;

/**
 * The objects that belong to a person and not to the workspace: a long query is only seen by
 * whoever asked for it, and each person edits their own draft. For each person of a case their own
 * is built.
 */
const PERSONAL_KEYS: readonly IdKey[] = [
  "jobId",
  "draftRevision",
  "modelDraftRevision",
  "dataRequestId",
];

/**
 * What is not an id but a value (the revision of the own draft): it is not crossed with that of the
 * other workspace nor looked for in the responses, because a short number appears in any text.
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
 * Which objects a recipe names: it is run once with ids that note which are read. That way what is
 * needed is built and each one is crossed with that of the other workspace.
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

/** A request about the data of that person, which says the placeholder of the workspace. */
async function requestOf(actor: Actor, workspaceId: string, mark: string): Promise<string> {
  const input = { kind: "data" as const, note: `Falta algo de ${mark}` };
  return (await createDataRequest(getDataRequestDeps(), actor, workspaceId, input)).id;
}

/** The file that is uploaded: always of the same length, with the workspace placeholder inside. */
export function csvOf(mark: string): Uint8Array {
  return new TextEncoder().encode(`id,nota\n1,${mark}\n2,${mark}\n`);
}
/** A chunk that is valid as the only chunk of the file of any workspace. */
export const UPLOAD_PART = csvOf(`marca-${uuidv7()}`);

export interface Workspace {
  readonly slug: string;
  readonly workspaceId: string;
  readonly owner: Actor;
  readonly ids: Ids;
  /**
   * Texts that only exist in this workspace: if they come out in a response of another, it leaked.
   */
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

/** A long query of this person. */
export async function jobOf(actor: Actor, workspaceId: string, connectionId: string) {
  const job = await submitQueryJob(getQueryJobDeps(), actor, workspaceId, {
    target: { kind: "ad_hoc", connectionId, text: SAMPLE_QUERY, parameters: [] },
    params: {},
    origin: "editor",
  });
  return job.jobId;
}

/**
 * This person's draft, with changes since the last version. Returns its revision: the one whoever
 * edits has in view.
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

/** A data model over that dataset, with a single measure that carries the placeholder. */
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

/** Like `draftWithChanges`, for the draft of a model. */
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

/**
 * The groups that are built only if the recipe names one of their objects: they are the ones that
 * weigh most.
 */
const FILE_KEYS: readonly IdKey[] = [
  "filesConnectionId",
  "uploadId",
  "completedUploadId",
  "tableId",
];
const RESOURCE_KEYS: readonly IdKey[] = ["resourceConnectionId", "resourceTableId"];

/**
 * Builds a workspace with its owner and what the recipe names, with the real services. The
 * connections, the catalog and the dataset with its versions always go: that way a list that does
 * not filter by the workspace brings something of the other and it shows. The files, the resources
 * and the long query (with its run in the history) go only if the recipe names one of theirs. Each
 * name and each value carries a placeholder of the workspace. What is not built is left with an id
 * that does not exist.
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

  // A page with one published version and one unpublished, both with the workspace placeholder.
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

  // A comparison rule. Its name does not admit the placeholder (it carries hyphens): it has its
  // own, which also counts as a workspace placeholder.
  const ruleMark = `regla_${uuidv7().slice(-12)}`;
  const madeRule = await createComparisonRule({ db }, owner, {
    workspaceId,
    name: ruleMark,
    alignment: { kind: "shift", amount: 52, unit: "week" },
  });

  // A data model with one published version and one unpublished.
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
    dataRequestId: absent(),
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
  // Another dataset, in saved mode: it is the one that can be refreshed.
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
  // The owner's long query runs in the process and leaves its run in the history.
  if (wants(["dataRequestId"])) ids.dataRequestId = await requestOf(owner, workspaceId, mark);
  if (wants(["jobId"])) ids.jobId = await jobOf(owner, workspaceId, connectionId);
  return { slug, workspaceId, owner, ids, marks: [mark, ruleMark] };
}

/**
 * A person of the workspace with a test role that brings exactly these permissions, and their own
 * objects. Theirs are requested while their role can still request them (like whoever lost a
 * permission after asking for a long query); afterwards their role is left with what the case says.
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
    } else if (key === "dataRequestId") {
      personal.dataRequestId = await requestOf(actor, home.workspaceId, home.marks.join(" "));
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

// ── What must not change ───────────────────────────────────────────────────────────────

/**
 * Tables with `workspace_id` that a rejected request may write, and why. Everything else of a
 * workspace stays the same after a rejection. A request made in another workspace does not write
 * even in these.
 */
export const LOG_TABLES: Readonly<Record<string, string>> = {
  audit_log: "la auditoría anota también lo que se negó",
  query_run: "el historial anota un intento rechazado de SQL libre (ADR 0032)",
};

/**
 * What is saved of a workspace, table by table (all those with `workspace_id`, also the log ones),
 * to see whether a request changed it.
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

/** The tables that changed between two snapshots, not counting those in `ignore`. */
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

// ── Calling a route ────────────────────────────────────────────────────────────────────

/** What a recipe asks for: the parts of the address, what comes after `?` and the body. */
export interface RouteCall {
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>>;
  /** JSON, or bytes as they are. */
  readonly body?: unknown;
}

export interface Answer {
  readonly status: number;
  readonly text: string;
}

/** Calls the route as the framework does: with the request and the parts of the address. */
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
    // An own copy: the body of a request is an `ArrayBuffer` that is not shared.
    init.body = call.body.slice();
    init.headers = { "content-type": "application/octet-stream" };
  } else if (call.body !== undefined) {
    init.body = JSON.stringify(call.body);
    init.headers = { "content-type": "application/json" };
  }
  const response = await handler(new Request(url, init), { params: Promise.resolve(params) });
  // It is read whole, also the one that answers in parts: that way what the route started finishes.
  return { status: response.status, text: await response.text() };
}

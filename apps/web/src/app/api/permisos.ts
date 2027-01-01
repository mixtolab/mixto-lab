/**
 * Which permission each API route asks for, in a single place (ADR 0136). The test next to it
 * (`permisos.test.ts`) finds the routes by reading the disk and, with the app and a test database,
 * checks for each one and each method what it really does: without a session it answers that
 * signing in is missing, a person of another workspace receives nothing, one of the workspace
 * without the permission receives the rejection and one with only that permission does not. A route
 * or a method that is not here gives red.
 *
 * A workspace route declares the list of permissions it asks for (all at once). If one of several
 * paths is enough, it declares each path: `anyOf`. Public routes go apart, each with its reason;
 * one without a reason gives red.
 *
 * The app does not import this file: it is the declaration the test enforces.
 */
import type { Permission } from "@mixto/core";

export const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/**
 * What a method asks for: one or more paths, and each path is a list of permissions that go together.
 */
export interface RouteNeed {
  readonly anyOf: readonly (readonly Permission[])[];
  /**
   * If it does not answer 403 to whoever does not have the permission, how it answers them and why.
   * Only when the rejection must not confirm that the object exists.
   */
  readonly deniedAs?: { readonly status: number; readonly why: string };
  /** The ways of asking that need something else, by the name of their recipe. */
  readonly forms?: Readonly<Record<string, RouteNeed>>;
}

/**
 * A route that today does not comply and its issue: the test demands that it fail just like that
 * (no more and nothing else), and gives red the day it stops failing, so that it is deleted from
 * here. It is a patch with a date (CLAUDE.md): only while the fix of the route does not get in.
 */
export interface KnownGap {
  readonly issue: string;
  readonly problems: readonly string[];
}

/** Asks for all these permissions at once. */
const needs = (...permissions: Permission[]): RouteNeed => ({ anyOf: [permissions] });
/** One of these paths is enough. */
const either = (...paths: (readonly Permission[])[]): RouteNeed => ({ anyOf: paths });

/** The workspace routes, by their folder from `src/app` and their method. */
export const ROUTE_PERMISSIONS: Readonly<Record<string, Partial<Record<HttpMethod, RouteNeed>>>> = {
  // ── Cache ──────────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/cache/invalidate": { POST: needs("workspace.configure") },
  "api/w/[slug]/connections/[id]/cache/invalidate": { POST: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/cache": {
    GET: needs("connection.manage"),
    PUT: needs("connection.manage"),
  },
  "api/w/[slug]/datasets/[datasetId]/cache/invalidate": { POST: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/cache/prewarm": { PUT: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/cache": { GET: needs("query.edit"), PUT: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/cache/stale": { PUT: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/saved": { GET: needs("query.edit"), PUT: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/saved/refresh": { POST: needs("query.edit") },

  // ── Catalog ───────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/connections/[id]/catalog": { GET: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/catalog/hints": { GET: needs("query.edit") },
  "api/w/[slug]/connections/[id]/catalog/refresh": { POST: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/catalog/resource": { GET: needs("connection.manage") },

  // ── Connections ─────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/connections": { GET: needs("connection.manage"), POST: needs("connection.manage") },
  "api/w/[slug]/connections/test": { POST: needs("connection.manage") },
  "api/w/[slug]/connections/[id]": {
    GET: needs("connection.manage"),
    PATCH: needs("connection.manage"),
    DELETE: needs("connection.manage"),
  },
  "api/w/[slug]/connections/[id]/test": { POST: needs("connection.manage") },
  "api/w/[slug]/connectors": { GET: needs("connection.manage") },

  // ── Uploaded files and loaded tables ─────────────────────────────────────────────────
  "api/w/[slug]/connections/[id]/files": {
    GET: needs("connection.manage"),
    POST: needs("connection.manage"),
  },
  "api/w/[slug]/connections/[id]/files/[uploadId]": { DELETE: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/files/[uploadId]/parts/[index]": {
    PUT: needs("connection.manage"),
  },
  "api/w/[slug]/connections/[id]/files/[uploadId]/complete": { POST: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/files/[uploadId]/preview": { POST: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/files/[uploadId]/load": { POST: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/tables/[tableId]": { DELETE: needs("connection.manage") },

  // ── Resources of a source ─────────────────────────────────────────────────────────────
  "api/w/[slug]/connections/[id]/resources": { GET: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/resources/preview": { POST: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/resources/load": { POST: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/tables/[tableId]/refresh": { POST: needs("connection.manage") },

  // ── Bringing a table ───────────────────────────────────────────────────────────────────
  // It ends in a dataset and maybe in a model, which is what `query.edit` allows. A table that is not
  // here yet asks besides for seeing the whole source (ADR 0032), as writing a query over it does.
  "api/w/[slug]/bring": { GET: needs("query.edit"), POST: needs("query.edit") },
  "api/w/[slug]/bring/table": { POST: needs("query.edit") },
  "api/w/[slug]/bring/joins": { POST: needs("query.edit") },

  // ── Datasets ───────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/datasets": { GET: needs("query.use"), POST: needs("query.edit") },
  "api/w/[slug]/dataset-connections": { GET: needs("query.use") },
  "api/w/[slug]/datasets/[datasetId]": {
    GET: needs("query.edit"),
    PATCH: needs("query.edit"),
    DELETE: needs("query.edit"),
  },
  "api/w/[slug]/datasets/[datasetId]/draft": { GET: needs("query.edit"), PUT: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/draft/keep": { POST: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/usages": { GET: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/impact": { GET: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/chain": { GET: needs("query.edit") },
  // The class of each column is decided by whoever administers data access, not by whoever edits the
  // query.
  "api/w/[slug]/datasets/[datasetId]/access": {
    GET: needs("data_access.manage"),
    PATCH: needs("data_access.manage"),
  },
  "api/w/[slug]/datasets/[datasetId]/access/open": { GET: needs("data_access.manage") },
  "api/w/[slug]/datasets/[datasetId]/compare": { GET: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/profile": { POST: needs("query.use") },
  "api/w/[slug]/datasets/[datasetId]/versions": {
    GET: needs("query.edit"),
    POST: needs("query.edit"),
  },
  "api/w/[slug]/datasets/[datasetId]/versions/[versionId]": { GET: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/versions/[versionId]/publish": { POST: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/versions/[versionId]/restore": { POST: needs("query.edit") },

  // ── Data models ───────────────────────────────────────────────────────────────────
  "api/w/[slug]/models": { GET: needs("query.use"), POST: needs("query.edit") },
  "api/w/[slug]/models/[modelId]": {
    GET: needs("query.use"),
    PATCH: needs("query.edit"),
    DELETE: needs("query.edit"),
  },
  "api/w/[slug]/models/[modelId]/impact": { GET: needs("query.edit") },
  "api/w/[slug]/models/[modelId]/draft": { GET: needs("query.edit"), PUT: needs("query.edit") },
  "api/w/[slug]/models/[modelId]/versions": {
    GET: needs("query.edit"),
    POST: needs("query.edit"),
  },
  // The published one. Any other is only there for whoever edits.
  "api/w/[slug]/models/[modelId]/versions/[versionId]": { GET: needs("query.use") },
  "api/w/[slug]/models/[modelId]/versions/[versionId]/publish": { POST: needs("query.edit") },
  "api/w/[slug]/models/[modelId]/versions/[versionId]/restore": { POST: needs("query.edit") },
  "api/w/[slug]/models/[modelId]/measures": {
    GET: needs("query.use"),
    POST: needs("query.edit"),
  },
  "api/w/[slug]/models/[modelId]/query": { POST: needs("query.use") },
  "api/w/[slug]/models/[modelId]/preview": { POST: needs("query.edit") },
  "api/w/[slug]/models/[modelId]/figures": { POST: needs("query.use") },
  "api/w/[slug]/models/[modelId]/pages": { GET: needs("query.use") },
  "api/w/[slug]/models/[modelId]/measures/[measure]/history": { GET: needs("query.edit") },
  // Verifying belongs to whoever administers, and they also have to be able to see the model.
  "api/w/[slug]/models/[modelId]/measures/[measure]/verification": {
    PUT: needs("query.edit", "content.verify"),
    DELETE: needs("query.edit", "content.verify"),
  },

  // ── Requests about the data (ADR 0393) ──────────────────────────────────────────────────
  // Whoever uses the data asks and takes back what is theirs; whoever changes it, answers.
  "api/w/[slug]/data-requests": { GET: needs("query.use"), POST: needs("query.use") },
  "api/w/[slug]/data-requests/[requestId]": {
    PATCH: needs("query.edit"),
    DELETE: needs("query.use"),
  },

  // ── Pages ────────────────────────────────────────────────────────────────────────────
  // The sample creates one of each: a connection, a dataset and a page (ADR 0304).
  "api/w/[slug]/sample": { POST: needs("connection.manage", "query.edit", "page.edit") },
  // `page.view` reads the published one and nothing else; drafts, versions and changes ask for
  // `page.edit`.
  "api/w/[slug]/pages": { GET: needs("page.view"), POST: needs("page.edit") },
  "api/w/[slug]/pages/validate": { POST: needs("page.edit") },
  "api/w/[slug]/pages/[pageId]": {
    GET: needs("page.view"),
    PATCH: needs("page.edit"),
    DELETE: needs("page.edit"),
  },
  "api/w/[slug]/pages/[pageId]/data": { POST: needs("page.view") },
  "api/w/[slug]/pages/[pageId]/analyst": { POST: needs("page.view", "agent.use") },
  "api/w/[slug]/pages/[pageId]/favorite": { POST: needs("page.view"), DELETE: needs("page.view") },
  // The page on screen notes that it was opened (ADR 0401): whoever can open it, and for themselves only.
  "api/w/[slug]/pages/[pageId]/opened": { POST: needs("page.view") },
  // The images of another origin of the published one (ADR 0212): the same door as the data.
  "api/w/[slug]/pages/[pageId]/images": { GET: needs("page.view") },
  "api/w/[slug]/pages/[pageId]/restore": { POST: needs("page.edit") },
  "api/w/[slug]/pages/[pageId]/state": { PATCH: needs("page.view") },
  "api/w/[slug]/pages/[pageId]/versions": { GET: needs("page.edit"), POST: needs("page.edit") },
  "api/w/[slug]/pages/[pageId]/versions/[versionId]": { GET: needs("page.edit") },
  // The editor preview (ADR 0236). The data, also, with the permission of each dataset.
  "api/w/[slug]/pages/[pageId]/versions/[versionId]/data": { POST: needs("page.edit") },
  // What is written and not saved (ADR 0329). With what it declares, the same permission as saving it.
  "api/w/[slug]/pages/[pageId]/draft": { POST: needs("page.edit") },
  "api/w/[slug]/pages/[pageId]/draft/data": { POST: needs("page.edit") },
  // Publishing a version that declares datasets also asks for reading them (ADR 0183, point 3):
  // that of the recipe declares one. A version without datasets is published with `page.edit`
  // alone.
  "api/w/[slug]/pages/[pageId]/versions/[versionId]/publish": {
    POST: needs("page.edit", "query.use"),
  },

  // ── Comparison rules ────────────────────────────────────────────────────────────── They belong
  // to whoever builds pages: whoever looks does not read them, the server applies them for them.
  // Saving one with an own calendar also asks for reading its dataset (`query.use`, ADR 0312): those
  // of the recipe only shift dates.
  "api/w/[slug]/comparison-rules": { GET: needs("page.edit"), POST: needs("page.edit") },
  "api/w/[slug]/comparison-rules/[ruleId]": {
    GET: needs("page.edit"),
    PATCH: needs("page.edit"),
    DELETE: needs("page.edit"),
  },

  // ── Queries ──────────────────────────────────────────────────────────────────────────
  // A query of one's own and a draft belong to whoever writes; what is published, to whoever uses
  // the data (ADR 0393). A long query, whatever it is over, to whoever writes.
  "api/w/[slug]/queries/run": {
    POST: { ...needs("query.edit"), forms: { dataset: needs("query.use") } },
  },
  "api/w/[slug]/queries/estimate": {
    POST: { ...needs("query.edit"), forms: { dataset: needs("query.use") } },
  },
  "api/w/[slug]/queries/jobs": { POST: needs("query.edit") },
  "api/w/[slug]/queries/jobs/[jobId]": {
    GET: {
      ...needs("query.edit"),
      deniedAs: {
        status: 404,
        why: "Quien ya no puede ejecutar consultas no sigue viendo lo que pidió antes: para esa persona la consulta larga no existe (server/query-jobs.ts, getQueryJob).",
      },
    },
  },
  "api/w/[slug]/queries/jobs/[jobId]/cancel": {
    POST: {
      ...needs("query.edit"),
      deniedAs: {
        status: 404,
        why: "Igual que verla: quien ya no puede ejecutar consultas no la encuentra (server/query-jobs.ts, cancelQueryJob).",
      },
    },
  },
  // Whoever sees the audit sees everyone's; whoever edits queries, only their own.
  "api/w/[slug]/queries/runs": { GET: either(["audit.view"], ["query.edit"]) },
};

/** The workspace routes that today do not comply, with what the test finds in each one. */
export const KNOWN_GAPS: Readonly<Record<string, Partial<Record<HttpMethod, KnownGap>>>> = {};

/**
 * The routes that do not ask for a session, each with its reason. What they do take care of is
 * tested by their own tests (the reason says which).
 */
export const PUBLIC_ROUTES: Readonly<Record<string, Partial<Record<HttpMethod, string>>>> = {
  "api/health": {
    GET: "La salud la piden el balanceador y el monitoreo, sin sesión. Solo dice si la base y la caché responden (server/health.test.ts).",
  },
  "api/internal/tick": {
    POST: "La llama el programador de tareas de la instalación, sin sesión: la cuida su secreto (TICK_SECRET), no una persona (server/tick.test.ts).",
  },
  "api/auth/oidc/start": {
    POST: "Empieza la entrada con el proveedor de identidad: quien llama todavía no entró (auth/oidc/start/route.test.ts).",
  },
  "api/auth/oidc/callback": {
    GET: "La vuelta del proveedor de identidad: quien llama todavía no entró. La cuida la cookie del flujo (server/auth/oidc.test.ts).",
  },
  "api/auth/oidc/callback/[provider]": {
    GET: "La vuelta de un proveedor configurado en la app: igual que la de arriba, con la cookie del flujo (app/api/auth/oidc/callback/callback.test.ts).",
    POST: "Apple vuelve con un formulario desde su sitio: solo se convierte en la dirección de arriba y no deja entrar a nadie (app/api/auth/oidc/callback/callback.test.ts).",
  },
  "api/auth/oidc/wait": {
    GET: "La ventana de la app de escritorio pregunta si la persona ya volvió del navegador: solo responde por el flujo de su propia cookie (app/api/auth/oidc/callback/callback.test.ts).",
  },
  "api/mcp": {
    POST: "La puerta de los agentes externos: no usa la sesión del navegador. La cuida la llave del agente, y cada herramienta pide sus permisos (server/agent-door/door.test.ts).",
  },
  "api/auth/sign-out": {
    POST: "Salir: sin sesión no hay nada que cerrar y responde igual (server/auth/auth.test.ts).",
  },
};

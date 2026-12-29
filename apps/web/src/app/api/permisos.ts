/**
 * Qué permiso pide cada ruta de la API, en un solo lugar (ADR 0136). La prueba de al lado
 * (`permisos.test.ts`) encuentra las rutas leyendo el disco y, con la app y una base de prueba,
 * comprueba por cada una y cada método lo que de verdad hace: sin sesión responde que falta entrar,
 * una persona de otro espacio no recibe nada, una del espacio sin el permiso recibe el rechazo y
 * una con solo ese permiso no. Una ruta o un método que no esté aquí da rojo.
 *
 * Una ruta del espacio declara la lista de permisos que pide (todos a la vez). Si basta uno de
 * varios caminos, declara cada camino: `anyOf`. Las rutas públicas van aparte, cada una con su
 * razón; una sin razón da rojo.
 *
 * Este archivo no lo importa la app: es la declaración que la prueba hace cumplir.
 */
import type { Permission } from "@mixto/core";

export const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** Lo que pide un método: uno o más caminos, y cada camino es una lista de permisos que van juntos. */
export interface RouteNeed {
  readonly anyOf: readonly (readonly Permission[])[];
  /**
   * Si a quien no tiene el permiso no le responde 403, cómo le responde y por qué. Solo cuando el
   * rechazo no debe confirmar que el objeto existe.
   */
  readonly deniedAs?: { readonly status: number; readonly why: string };
}

/**
 * Una ruta que hoy no cumple y su issue: la prueba exige que falle justo así (ni más ni otra
 * cosa), y da rojo el día que deje de fallar, para que se borre de aquí. Es un parche con fecha
 * (CLAUDE.md): solo mientras el arreglo de la ruta no entra.
 */
export interface KnownGap {
  readonly issue: string;
  readonly problems: readonly string[];
}

/** Pide todos estos permisos a la vez. */
const needs = (...permissions: Permission[]): RouteNeed => ({ anyOf: [permissions] });
/** Basta con uno de estos caminos. */
const either = (...paths: (readonly Permission[])[]): RouteNeed => ({ anyOf: paths });

/** Las rutas del espacio, por su carpeta desde `src/app` y su método. */
export const ROUTE_PERMISSIONS: Readonly<Record<string, Partial<Record<HttpMethod, RouteNeed>>>> = {
  // ── Caché ──────────────────────────────────────────────────────────────────────────────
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

  // ── Catálogo ───────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/connections/[id]/catalog": { GET: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/catalog/hints": { GET: needs("query.edit") },
  "api/w/[slug]/connections/[id]/catalog/refresh": { POST: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/catalog/resource": { GET: needs("connection.manage") },

  // ── Conexiones ─────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/connections": { GET: needs("connection.manage"), POST: needs("connection.manage") },
  "api/w/[slug]/connections/test": { POST: needs("connection.manage") },
  "api/w/[slug]/connections/[id]": {
    GET: needs("connection.manage"),
    PATCH: needs("connection.manage"),
    DELETE: needs("connection.manage"),
  },
  "api/w/[slug]/connections/[id]/test": { POST: needs("connection.manage") },
  "api/w/[slug]/connectors": { GET: needs("connection.manage") },

  // ── Archivos subidos y tablas cargadas ─────────────────────────────────────────────────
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

  // ── Recursos de una fuente ─────────────────────────────────────────────────────────────
  "api/w/[slug]/connections/[id]/resources": { GET: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/resources/preview": { POST: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/resources/load": { POST: needs("connection.manage") },
  "api/w/[slug]/connections/[id]/tables/[tableId]/refresh": { POST: needs("connection.manage") },

  // ── Datasets ───────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/datasets": { GET: needs("query.edit"), POST: needs("query.edit") },
  "api/w/[slug]/dataset-connections": { GET: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]": {
    GET: needs("query.edit"),
    PATCH: needs("query.edit"),
    DELETE: needs("query.edit"),
  },
  "api/w/[slug]/datasets/[datasetId]/draft": { GET: needs("query.edit"), PUT: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/usages": { GET: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/chain": { GET: needs("query.edit") },
  // La clase de cada columna la decide quien administra el acceso a datos, no quien edita la consulta.
  "api/w/[slug]/datasets/[datasetId]/access": {
    GET: needs("data_access.manage"),
    PATCH: needs("data_access.manage"),
  },
  "api/w/[slug]/datasets/[datasetId]/access/open": { GET: needs("data_access.manage") },
  "api/w/[slug]/datasets/[datasetId]/compare": { GET: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/versions": {
    GET: needs("query.edit"),
    POST: needs("query.edit"),
  },
  "api/w/[slug]/datasets/[datasetId]/versions/[versionId]": { GET: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/versions/[versionId]/publish": { POST: needs("query.edit") },
  "api/w/[slug]/datasets/[datasetId]/versions/[versionId]/restore": { POST: needs("query.edit") },

  // ── Modelos de datos ───────────────────────────────────────────────────────────────────
  "api/w/[slug]/models": { GET: needs("query.edit"), POST: needs("query.edit") },
  "api/w/[slug]/models/[modelId]": {
    GET: needs("query.edit"),
    PATCH: needs("query.edit"),
    DELETE: needs("query.edit"),
  },
  "api/w/[slug]/models/[modelId]/draft": { GET: needs("query.edit"), PUT: needs("query.edit") },
  "api/w/[slug]/models/[modelId]/versions": {
    GET: needs("query.edit"),
    POST: needs("query.edit"),
  },
  "api/w/[slug]/models/[modelId]/versions/[versionId]": { GET: needs("query.edit") },
  "api/w/[slug]/models/[modelId]/versions/[versionId]/publish": { POST: needs("query.edit") },
  "api/w/[slug]/models/[modelId]/versions/[versionId]/restore": { POST: needs("query.edit") },
  "api/w/[slug]/models/[modelId]/measures": { GET: needs("query.edit") },
  "api/w/[slug]/models/[modelId]/query": { POST: needs("query.edit") },
  "api/w/[slug]/models/[modelId]/measures/[measure]/history": { GET: needs("query.edit") },
  // Verificar es de quien administra, y además tiene que poder ver el modelo.
  "api/w/[slug]/models/[modelId]/measures/[measure]/verification": {
    PUT: needs("query.edit", "content.verify"),
    DELETE: needs("query.edit", "content.verify"),
  },

  // ── Páginas ────────────────────────────────────────────────────────────────────────────
  // `page.view` lee la publicada y nada más; borradores, versiones y cambios piden `page.edit`.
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
  // Las imágenes de otro origen de la publicada (ADR 0212): la misma puerta que los datos.
  "api/w/[slug]/pages/[pageId]/images": { GET: needs("page.view") },
  "api/w/[slug]/pages/[pageId]/restore": { POST: needs("page.edit") },
  "api/w/[slug]/pages/[pageId]/state": { PATCH: needs("page.view") },
  "api/w/[slug]/pages/[pageId]/versions": { GET: needs("page.edit"), POST: needs("page.edit") },
  "api/w/[slug]/pages/[pageId]/versions/[versionId]": { GET: needs("page.edit") },
  // La vista previa del editor (ADR 0236). Los datos, además, con el permiso de cada dataset.
  "api/w/[slug]/pages/[pageId]/versions/[versionId]/data": { POST: needs("page.edit") },
  // Publicar una versión que declara datasets pide además leerlos (ADR 0183, punto 3): la de la
  // receta declara uno. Una versión sin datasets se publica solo con `page.edit`.
  "api/w/[slug]/pages/[pageId]/versions/[versionId]/publish": {
    POST: needs("page.edit", "query.edit"),
  },

  // ── Reglas de comparación ──────────────────────────────────────────────────────────────
  // Son de quien arma páginas: quien mira no las lee, el servidor las aplica por él.
  "api/w/[slug]/comparison-rules": { GET: needs("page.edit"), POST: needs("page.edit") },
  "api/w/[slug]/comparison-rules/[ruleId]": {
    GET: needs("page.edit"),
    PATCH: needs("page.edit"),
    DELETE: needs("page.edit"),
  },

  // ── Consultas ──────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/queries/run": { POST: needs("query.edit") },
  "api/w/[slug]/queries/estimate": { POST: needs("query.edit") },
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
  // Quien ve la auditoría ve las de todos; quien edita consultas, solo las suyas.
  "api/w/[slug]/queries/runs": { GET: either(["audit.view"], ["query.edit"]) },
};

/** Las rutas del espacio que hoy no cumplen, con lo que la prueba encuentra en cada una. */
export const KNOWN_GAPS: Readonly<Record<string, Partial<Record<HttpMethod, KnownGap>>>> = {};

/**
 * Las rutas que no piden sesión, cada una con su razón. Lo que sí cuidan lo prueban sus propias
 * pruebas (dice cuál en la razón).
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
  "api/mcp": {
    POST: "La puerta de los agentes externos: no usa la sesión del navegador. La cuida la llave del agente, y cada herramienta pide sus permisos (server/agent-door/door.test.ts).",
  },
  "api/auth/sign-out": {
    POST: "Salir: sin sesión no hay nada que cerrar y responde igual (server/auth/auth.test.ts).",
  },
};

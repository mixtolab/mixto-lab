/**
 * Cómo se llama a cada ruta del espacio con un pedido que vale (ADR 0136): las partes de la
 * dirección, lo de `?` y el cuerpo, y qué responde a quien tiene el permiso. La prueba de permisos
 * usa la misma receta para cada caso (sin sesión, otro espacio, sin el permiso, solo ese permiso),
 * así el rechazo nunca sale de un pedido mal armado: la dueña de un espacio, con la misma receta,
 * tiene que recibir lo que dice `ok`.
 *
 * Una ruta o un método declarado en `permisos.ts` sin su receta aquí da rojo.
 */
import { SAMPLE_HOST, SAMPLE_PASSWORD } from "@mixto/connectors/testing";
import { uuidv7 } from "@mixto/core";
import { parseLoadEvent } from "@/lib/file-api";
import { parseSavedEvent } from "@/lib/saved-api";
import { datasetAccessRevision } from "@/server/data-access";
import type { HttpMethod } from "./permisos";
import {
  type IdKey,
  type Ids,
  modelDocumentOf,
  type RouteCall,
  UPLOAD_PART,
} from "./test-permisos-mundo";

export interface Recipe {
  readonly call: (ids: Ids) => RouteCall;
  /** Lo que responde a quien tiene el permiso. */
  readonly ok: number;
  /**
   * Los ids que solo filtran una lista: con el de otro espacio la lista responde bien y vacía. Lo
   * que se mira entonces es que no traiga nada de ese otro espacio.
   */
  readonly filters?: readonly IdKey[];
  /** Una respuesta por partes que termina bien dice cómo: si no, el pedido no valió. */
  readonly done?: (text: string) => boolean;
  /**
   * Lo que el espacio tiene que tener aunque la receta no lo nombre: una lista sin nada del espacio
   * no muestra si filtra.
   */
  readonly world?: readonly IdKey[];
  /**
   * La respuesta de quien puede trae la marca de su espacio. Así una lista que mostrara la de otro
   * espacio se nota, y una vacía no pasa por buena. `always`: a la dueña y a quien tiene solo el
   * permiso; `owner`: solo a la dueña, cuando con solo el permiso se ve menos (lo suyo, sin nombres).
   */
  readonly shows?: "always" | "owner";
  /**
   * Por qué la respuesta no trae nada propio del espacio, cuando no lo trae. Una lectura (`GET`) y
   * toda receta que no nombra ningún id dicen `shows` o esto: sin un id que cruzar, lo único que
   * prueba el filtro del espacio es que la respuesta traiga lo suyo y no lo del otro. Sin ninguna de
   * las dos, la declaración da rojo: una lista de algo que el mundo no arma no pasa en silencio.
   */
  readonly showsNothing?: string;
  /** Cuando la ruta acepta varias formas de pedido, cuál es esta: cada una se prueba aparte. */
  readonly form?: string;
}

const definition = { parameters: [], columns: [], references: [], summaryOf: null };
const emptyPage = {
  schemaVersion: 1,
  title: "Página de prueba",
  datasets: {},
  variables: {},
  widgets: [],
};
const SAMPLE_QUERY = 'select * from "tienda"."pedidos"';
/** Un cursor que vale para la lista de datasets sin política: desde antes del primero. */
const FIRST_OPEN_PAGE = Buffer.from(JSON.stringify(["", uuidv7()]), "utf8").toString("base64url");
/** La huella de un dataset sin política de acceso: lo que manda quien la vio vacía. */
const NO_POLICY_REVISION = datasetAccessRevision({ rows: [], columns: [] });

/** La última línea de una respuesta por partes, leída como la lee la pantalla, es la de `done`. */
const endsDone = (text: string): boolean =>
  parseLoadEvent(text.trim().split("\n").at(-1) ?? "")?.type === "done";

/** Lo mismo para el refresco de un dataset guardado. */
const savedDone = (text: string): boolean =>
  parseSavedEvent(text.trim().split("\n").at(-1) ?? "")?.type === "done";

const ok200 = (call: (ids: Ids) => RouteCall): Recipe => ({ call, ok: 200 });
/** Una lectura que responde 200 y trae lo del espacio: una lista, o el objeto que nombra. */
const shows200 = (call: (ids: Ids) => RouteCall): Recipe => ({ call, ok: 200, shows: "always" });
/** Una que responde 200 sin nada propio del espacio, y dice por qué. */
const plain200 = (showsNothing: string, call: (ids: Ids) => RouteCall): Recipe => ({
  call,
  ok: 200,
  showsNothing,
});

const SAME_SOURCE =
  "Trae lo que dice la fuente de prueba, que es la misma en los dos espacios: sin nombres del espacio.";
const SAME_COMPARE =
  "Trae las diferencias entre dos versiones: líneas de la consulta, parámetros y columnas, sin nombres del espacio.";
const CACHE_SETTINGS =
  "Trae la política de caché y sus plazos: valores, sin nombres ni textos del espacio.";

/**
 * Las dos formas de pedir una consulta (`runBodySchema`): un dataset publicado o una consulta suelta
 * sobre una conexión. Cada una lee su objeto por otro camino, así que cada una se cruza aparte.
 */
const bothForms = (ok: number): readonly Recipe[] => [
  {
    form: "dataset",
    call: (ids) => ({ body: { datasetId: ids.datasetId, source: "published" } }),
    ok,
  },
  {
    form: "consulta suelta",
    call: (ids) => ({
      body: { connectionId: ids.connectionId, text: SAMPLE_QUERY, parameters: [] },
    }),
    ok,
  },
];

/** Una receta, o una por cada forma de pedido que acepta la ruta. */
export type Recipes = Recipe | readonly Recipe[];

/** Las recetas de una ruta y un método, siempre como lista. */
export const recipesOf = (entry: Recipes | undefined): readonly Recipe[] =>
  entry === undefined ? [] : "call" in entry ? [entry] : entry;

export const RECIPES: Readonly<Record<string, Partial<Record<HttpMethod, Recipes>>>> = {
  // ── Caché ──────────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/cache/invalidate": {
    POST: plain200(
      "Responde el alcance y la hora de la invalidación: no lee nada guardado del espacio.",
      () => ({}),
    ),
  },
  "api/w/[slug]/connections/[id]/cache/invalidate": {
    POST: ok200((ids) => ({ params: { id: ids.connectionId } })),
  },
  "api/w/[slug]/connections/[id]/cache": {
    GET: plain200(CACHE_SETTINGS, (ids) => ({ params: { id: ids.connectionId } })),
    PUT: ok200((ids) => ({
      params: { id: ids.connectionId },
      body: { policy: { kind: "manual" } },
    })),
  },
  "api/w/[slug]/datasets/[datasetId]/cache/invalidate": {
    POST: ok200((ids) => ({ params: { datasetId: ids.datasetId } })),
  },
  "api/w/[slug]/datasets/[datasetId]/cache/prewarm": {
    PUT: ok200((ids) => ({ params: { datasetId: ids.datasetId }, body: { enabled: false } })),
  },
  "api/w/[slug]/datasets/[datasetId]/cache": {
    GET: plain200(CACHE_SETTINGS, (ids) => ({ params: { datasetId: ids.datasetId } })),
    PUT: ok200((ids) => ({
      params: { datasetId: ids.datasetId },
      body: { policy: { kind: "duration", seconds: 90 } },
    })),
  },
  "api/w/[slug]/datasets/[datasetId]/cache/stale": {
    PUT: ok200((ids) => ({ params: { datasetId: ids.datasetId }, body: { seconds: 60 } })),
  },
  "api/w/[slug]/datasets/[datasetId]/saved": {
    GET: plain200("cómo se guarda el dataset: números, fechas y opciones, sin nombres", (ids) => ({
      params: { datasetId: ids.datasetId },
    })),
    PUT: ok200((ids) => ({
      params: { datasetId: ids.datasetId },
      body: {
        enabled: true,
        maxRows: null,
        maxBytes: null,
        expectedSeconds: 3600,
        fallback: "source",
      },
    })),
  },
  "api/w/[slug]/datasets/[datasetId]/saved/refresh": {
    POST: {
      call: (ids) => ({ params: { datasetId: ids.savedDatasetId } }),
      ok: 200,
      done: savedDone,
    },
  },

  // ── Catálogo ───────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/connections/[id]/catalog": {
    GET: plain200(SAME_SOURCE, (ids) => ({ params: { id: ids.connectionId } })),
  },
  "api/w/[slug]/connections/[id]/catalog/hints": {
    GET: plain200(SAME_SOURCE, (ids) => ({
      params: { id: ids.connectionId },
      query: { q: "ped", tables: JSON.stringify([["tienda", "pedidos"]]) },
    })),
  },
  "api/w/[slug]/connections/[id]/catalog/refresh": {
    POST: ok200((ids) => ({ params: { id: ids.connectionId } })),
  },
  "api/w/[slug]/connections/[id]/catalog/resource": {
    GET: plain200(SAME_SOURCE, (ids) => ({
      params: { id: ids.connectionId },
      query: { path: JSON.stringify(["tienda", "pedidos"]) },
    })),
  },

  // ── Conexiones ─────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/connections": {
    GET: shows200(() => ({})),
    POST: {
      call: () => ({
        body: {
          name: "Conexión nueva",
          connectorId: "memory-sql",
          config: {
            host: SAMPLE_HOST,
            port: 7000,
            user: "lectora",
            password: SAMPLE_PASSWORD,
          },
        },
      }),
      ok: 201,
      showsNothing:
        "Crea una conexión y devuelve la creada: no lee nada que ya esté guardado en el espacio.",
    },
  },
  "api/w/[slug]/connections/test": {
    // Probar unos datos sobre una conexión guardada: lo que no se escribe sale de la guardada.
    POST: ok200((ids) => ({
      body: {
        connectorId: "memory-sql",
        config: { host: SAMPLE_HOST, port: 7000, user: "lectora" },
        connectionId: ids.connectionId,
      },
    })),
  },
  "api/w/[slug]/connections/[id]": {
    GET: shows200((ids) => ({ params: { id: ids.connectionId } })),
    PATCH: ok200((ids) => ({ params: { id: ids.connectionId }, body: { name: "Otro nombre" } })),
    DELETE: { call: (ids) => ({ params: { id: ids.spareConnectionId } }), ok: 204 },
  },
  "api/w/[slug]/connections/[id]/test": {
    POST: ok200((ids) => ({ params: { id: ids.connectionId } })),
  },
  "api/w/[slug]/connectors": {
    GET: plain200(
      "Los conectores instalados son de la instalación, no de un espacio: la misma lista para todos.",
      () => ({}),
    ),
  },

  // ── Archivos subidos y tablas cargadas ─────────────────────────────────────────────────
  "api/w/[slug]/connections/[id]/files": {
    GET: shows200((ids) => ({ params: { id: ids.filesConnectionId } })),
    POST: {
      call: (ids) => ({
        params: { id: ids.filesConnectionId },
        body: { name: "nuevo.csv", size: UPLOAD_PART.byteLength },
      }),
      ok: 201,
    },
  },
  "api/w/[slug]/connections/[id]/files/[uploadId]": {
    DELETE: {
      call: (ids) => ({ params: { id: ids.filesConnectionId, uploadId: ids.uploadId } }),
      ok: 204,
    },
  },
  "api/w/[slug]/connections/[id]/files/[uploadId]/parts/[index]": {
    PUT: {
      call: (ids) => ({
        params: { id: ids.filesConnectionId, uploadId: ids.uploadId, index: "0" },
        body: UPLOAD_PART,
      }),
      ok: 204,
    },
  },
  "api/w/[slug]/connections/[id]/files/[uploadId]/complete": {
    POST: ok200((ids) => ({ params: { id: ids.filesConnectionId, uploadId: ids.uploadId } })),
  },
  "api/w/[slug]/connections/[id]/files/[uploadId]/preview": {
    POST: ok200((ids) => ({
      params: { id: ids.filesConnectionId, uploadId: ids.completedUploadId },
    })),
  },
  "api/w/[slug]/connections/[id]/files/[uploadId]/load": {
    POST: {
      call: (ids) => ({
        params: { id: ids.filesConnectionId, uploadId: ids.completedUploadId },
        // Se recarga encima de la tabla que ya está: reemplazar pide su mismo nombre.
        body: { table: "ventas", replaces: ids.tableId },
      }),
      ok: 200,
      done: endsDone,
    },
  },
  "api/w/[slug]/connections/[id]/tables/[tableId]": {
    DELETE: {
      call: (ids) => ({ params: { id: ids.filesConnectionId, tableId: ids.tableId } }),
      ok: 204,
    },
  },

  // ── Recursos de una fuente ─────────────────────────────────────────────────────────────
  "api/w/[slug]/connections/[id]/resources": {
    GET: plain200(
      "Trae las tablas cargadas de la fuente, y el nombre de la tabla de prueba es fijo: sin la marca.",
      (ids) => ({ params: { id: ids.resourceConnectionId } }),
    ),
  },
  "api/w/[slug]/connections/[id]/resources/preview": {
    POST: ok200((ids) => ({ params: { id: ids.resourceConnectionId }, body: { options: {} } })),
  },
  "api/w/[slug]/connections/[id]/resources/load": {
    POST: {
      call: (ids) => ({
        params: { id: ids.resourceConnectionId },
        body: { table: "recurso", replaces: ids.resourceTableId },
      }),
      ok: 200,
      done: endsDone,
    },
  },
  "api/w/[slug]/connections/[id]/tables/[tableId]/refresh": {
    POST: {
      call: (ids) => ({ params: { id: ids.resourceConnectionId, tableId: ids.resourceTableId } }),
      ok: 200,
      done: endsDone,
    },
  },

  // ── El ejemplo ─────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/sample": {
    POST: {
      call: () => ({ body: { locale: "es" } }),
      ok: 201,
      showsNothing:
        "Crea una conexión, un dataset y una página con datos inventados y devuelve la dirección de la página: no lee nada que ya esté guardado en el espacio.",
    },
  },

  // ── Datasets ───────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/datasets": {
    GET: shows200(() => ({})),
    POST: {
      call: (ids) => ({ body: { connectionId: ids.connectionId, name: "Nuevo de prueba" } }),
      ok: 201,
    },
  },
  "api/w/[slug]/dataset-connections": { GET: shows200(() => ({})) },
  "api/w/[slug]/datasets/[datasetId]": {
    GET: shows200((ids) => ({ params: { datasetId: ids.datasetId } })),
    PATCH: ok200((ids) => ({
      params: { datasetId: ids.datasetId },
      body: { name: "Otro nombre" },
    })),
    DELETE: {
      call: (ids) => ({ params: { datasetId: ids.datasetId }, body: { confirm: true } }),
      ok: 204,
    },
  },
  "api/w/[slug]/datasets/[datasetId]/chain": {
    GET: shows200((ids) => ({ params: { datasetId: ids.datasetId } })),
  },
  "api/w/[slug]/datasets/[datasetId]/draft": {
    GET: plain200(
      "Trae el borrador de quien pide: el texto de la consulta y su definición, sin nombres del espacio.",
      (ids) => ({ params: { datasetId: ids.datasetId } }),
    ),
    PUT: ok200((ids) => ({
      params: { datasetId: ids.datasetId },
      body: { query: SAMPLE_QUERY, definition, expectedRevision: Number(ids.draftRevision) },
    })),
  },
  "api/w/[slug]/datasets/[datasetId]/usages": {
    GET: plain200(
      "Hoy nada usa un dataset (las páginas llegan en F2) y responde vacío. Cuando algo lo use, pasa a shows.",
      (ids) => ({ params: { datasetId: ids.datasetId } }),
    ),
  },
  "api/w/[slug]/datasets/[datasetId]/access": {
    // La ficha nombra la conexión del dataset, que lleva la marca del espacio.
    GET: shows200((ids) => ({ params: { datasetId: ids.datasetId } })),
    // El dataset del mundo no tiene política: se manda la huella de la política vacía y la misma
    // lista vacía, así el pedido vale las veces que se repita y no deja nada marcado.
    PATCH: ok200((ids) => ({
      params: { datasetId: ids.datasetId },
      body: { expectedRevision: NO_POLICY_REVISION, columns: [] },
    })),
  },
  "api/w/[slug]/datasets/[datasetId]/access/open": {
    GET: plain200(
      "El mundo arma un solo dataset por conexión: la lista de los demás sin política sale vacía. Que nombre solo los del espacio lo prueba `data-access-api.test.ts`.",
      (ids) => ({ params: { datasetId: ids.datasetId }, query: { after: FIRST_OPEN_PAGE } }),
    ),
  },
  "api/w/[slug]/datasets/[datasetId]/compare": {
    GET: plain200(SAME_COMPARE, (ids) => ({
      params: { datasetId: ids.datasetId },
      query: { from: `v:${ids.versionId}`, to: `v:${ids.unpublishedVersionId}` },
    })),
  },
  "api/w/[slug]/datasets/[datasetId]/versions": {
    GET: shows200((ids) => ({ params: { datasetId: ids.datasetId } })),
    POST: {
      // Guarda el borrador de quien pide: el suyo, con cambios desde la última versión.
      call: (ids) => ({
        params: { datasetId: ids.datasetId },
        body: { note: "Otra", expectedRevision: Number(ids.draftRevision) },
      }),
      ok: 201,
    },
  },
  "api/w/[slug]/datasets/[datasetId]/versions/[versionId]": {
    GET: shows200((ids) => ({ params: { datasetId: ids.datasetId, versionId: ids.versionId } })),
  },
  "api/w/[slug]/datasets/[datasetId]/versions/[versionId]/publish": {
    POST: ok200((ids) => ({
      params: { datasetId: ids.datasetId, versionId: ids.unpublishedVersionId },
    })),
  },
  "api/w/[slug]/datasets/[datasetId]/versions/[versionId]/restore": {
    POST: ok200((ids) => ({
      params: { datasetId: ids.datasetId, versionId: ids.versionId },
      body: { force: true },
    })),
  },

  // ── Modelos de datos ───────────────────────────────────────────────────────────────────
  "api/w/[slug]/models": {
    GET: shows200(() => ({})),
    POST: {
      call: () => ({ body: { name: "Nuevo de prueba" } }),
      ok: 201,
      showsNothing: "Responde el modelo recién creado, con el nombre que se mandó.",
    },
  },
  "api/w/[slug]/models/[modelId]": {
    GET: shows200((ids) => ({ params: { modelId: ids.modelId } })),
    PATCH: ok200((ids) => ({ params: { modelId: ids.modelId }, body: { name: "Otro nombre" } })),
    DELETE: { call: (ids) => ({ params: { modelId: ids.modelId } }), ok: 204 },
  },
  "api/w/[slug]/models/[modelId]/draft": {
    GET: plain200(
      "Trae el borrador de quien pide, que para otra persona sale de lo último guardado.",
      (ids) => ({ params: { modelId: ids.modelId } }),
    ),
    PUT: ok200((ids) => ({
      params: { modelId: ids.modelId },
      body: {
        document: modelDocumentOf(ids.datasetId, "Otra"),
        expectedRevision: Number(ids.modelDraftRevision),
      },
    })),
  },
  "api/w/[slug]/models/[modelId]/versions": {
    GET: shows200((ids) => ({ params: { modelId: ids.modelId } })),
    POST: {
      call: (ids) => ({
        params: { modelId: ids.modelId },
        body: { note: "Otra", expectedRevision: Number(ids.modelDraftRevision) },
      }),
      ok: 201,
    },
  },
  "api/w/[slug]/models/[modelId]/versions/[versionId]": {
    GET: shows200((ids) => ({
      params: { modelId: ids.modelId, versionId: ids.modelVersionId },
    })),
  },
  "api/w/[slug]/models/[modelId]/versions/[versionId]/publish": {
    POST: ok200((ids) => ({
      params: { modelId: ids.modelId, versionId: ids.unpublishedModelVersionId },
    })),
  },
  "api/w/[slug]/models/[modelId]/versions/[versionId]/restore": {
    POST: ok200((ids) => ({
      params: { modelId: ids.modelId, versionId: ids.modelVersionId },
      body: { force: true },
    })),
  },
  "api/w/[slug]/models/[modelId]/measures": {
    GET: shows200((ids) => ({ params: { modelId: ids.modelId } })),
  },
  "api/w/[slug]/models/[modelId]/query": {
    // El conector de prueba no agrupa en la fuente: quien puede preguntar llega hasta el motor,
    // que pide copias (409). Las cifras se prueban contra Postgres en model-query.test.ts.
    POST: {
      call: (ids) => ({ params: { modelId: ids.modelId }, body: { measures: ["pedidos"] } }),
      ok: 409,
    },
  },
  "api/w/[slug]/models/[modelId]/measures/[measure]/history": {
    GET: shows200((ids) => ({ params: { modelId: ids.modelId, measure: "pedidos" } })),
  },
  "api/w/[slug]/models/[modelId]/measures/[measure]/verification": {
    PUT: {
      call: (ids) => ({
        params: { modelId: ids.modelId, measure: "pedidos" },
        body: {
          versionId: ids.modelVersionId,
          datasetVersions: { [ids.datasetId]: ids.versionId },
          // La medida del mundo de prueba cuenta filas: su cifra no depende de la moneda.
          workspaceSettings: { timezone: "Etc/UTC", weekStart: 1 },
        },
      }),
      ok: 204,
    },
    DELETE: { call: (ids) => ({ params: { modelId: ids.modelId, measure: "pedidos" } }), ok: 204 },
  },

  // ── Páginas ────────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/pages": {
    GET: shows200(() => ({})),
    POST: {
      call: () => ({
        body: {
          name: "Otra página",
          slug: `otra-${uuidv7()}`,
          document: emptyPage,
        },
      }),
      ok: 201,
      showsNothing: "Responde la página recién creada, con lo que trae el pedido.",
    },
  },
  "api/w/[slug]/pages/validate": {
    POST: plain200("Responde solo sobre el documento que trae el pedido.", () => ({
      body: { document: emptyPage },
    })),
  },
  "api/w/[slug]/pages/[pageId]": {
    GET: shows200((ids) => ({ params: { pageId: ids.pageId } })),
    PATCH: plain200("Responde solo si el título siguió al nombre.", (ids) => ({
      params: { pageId: ids.pageId },
      body: { name: "Otro nombre", from: { name: ids.pageName, folder: ids.pageFolder } },
    })),
    DELETE: { call: (ids) => ({ params: { pageId: ids.pageId } }), ok: 204 },
  },
  "api/w/[slug]/pages/[pageId]/restore": {
    POST: plain200("Responde solo la dirección con la que quedó.", (ids) => ({
      params: { pageId: ids.pageId },
    })),
  },
  "api/w/[slug]/pages/[pageId]/data": {
    POST: plain200(
      "La página publicada no tiene widgets: la respuesta por partes sale vacía.",
      (ids) => ({
        params: { pageId: ids.pageId },
        body: { protocol: 1, versionId: ids.pageVersionId, variables: {}, widgets: [] },
      }),
    ),
  },
  "api/w/[slug]/pages/[pageId]/images": {
    // La publicada del mundo no tiene widgets: quien puede ver la página pasa la puerta y recibe el
    // 400 de un widget que no está; quien no, el rechazo. La imagen servida de verdad la prueban
    // `page-images.test.ts` y el recorrido `imagenes-de-otro-origen.spec.ts`.
    GET: {
      call: (ids) => ({
        params: { pageId: ids.pageId },
        query: { version: ids.pageVersionId, widget: "ninguno", image: "image" },
      }),
      ok: 400,
      done: (text) => text.includes("unknown_widget"),
      showsNothing: "Responde que el widget no está en la página: no trae nada del espacio.",
    },
  },
  "api/w/[slug]/pages/[pageId]/analyst": {
    POST: {
      call: (ids) => ({
        params: { pageId: ids.pageId },
        body: { protocol: 1, versionId: ids.pageVersionId, variables: {}, widgets: [] },
      }),
      ok: 409,
      done: (text) => text.includes("analyst_off"),
      showsNothing: "Sin modelo configurado dice que el analista está apagado: no lee la página.",
    },
  },
  "api/w/[slug]/pages/[pageId]/favorite": {
    POST: { call: (ids) => ({ params: { pageId: ids.pageId } }), ok: 204 },
    DELETE: { call: (ids) => ({ params: { pageId: ids.pageId } }), ok: 204 },
  },
  "api/w/[slug]/pages/[pageId]/state": {
    PATCH: {
      call: (ids) => ({
        params: { pageId: ids.pageId },
        body: { versionId: ids.pageVersionId, changes: {}, forget: [] },
      }),
      ok: 204,
    },
  },
  "api/w/[slug]/pages/[pageId]/versions": {
    GET: shows200((ids) => ({ params: { pageId: ids.pageId } })),
    POST: {
      call: (ids) => ({
        params: { pageId: ids.pageId },
        body: { document: emptyPage, baseNumber: Number(ids.pageBaseNumber) },
      }),
      ok: 201,
    },
  },
  "api/w/[slug]/pages/[pageId]/versions/[versionId]": {
    GET: shows200((ids) => ({
      params: { pageId: ids.pageId, versionId: ids.unpublishedPageVersionId },
    })),
  },
  "api/w/[slug]/pages/[pageId]/versions/[versionId]/data": {
    POST: plain200("La versión no tiene widgets: la respuesta por partes sale vacía.", (ids) => ({
      params: { pageId: ids.pageId, versionId: ids.unpublishedPageVersionId },
      body: { protocol: 1, versionId: ids.unpublishedPageVersionId, variables: {}, widgets: [] },
    })),
  },
  "api/w/[slug]/pages/[pageId]/versions/[versionId]/publish": {
    POST: ok200((ids) => ({
      params: { pageId: ids.pageId, versionId: ids.unpublishedPageVersionId },
    })),
  },

  // ── Reglas de comparación ──────────────────────────────────────────────────────────────
  "api/w/[slug]/comparison-rules": {
    GET: shows200(() => ({})),
    POST: {
      call: () => ({
        body: {
          name: `otra_${uuidv7().slice(-12)}`,
          alignment: { kind: "shift", amount: 1, unit: "year" },
        },
      }),
      ok: 201,
      showsNothing: "Responde la regla recién creada, con lo que trae el pedido.",
    },
  },
  "api/w/[slug]/comparison-rules/[ruleId]": {
    GET: shows200((ids) => ({ params: { ruleId: ids.comparisonRuleId } })),
    PATCH: {
      call: (ids) => ({
        params: { ruleId: ids.comparisonRuleId },
        body: {
          alignment: { kind: "shift", amount: 1, unit: "year" },
          baseRevision: Number(ids.comparisonRuleRevision),
        },
      }),
      ok: 200,
    },
    DELETE: {
      call: (ids) => ({ params: { ruleId: ids.comparisonRuleId } }),
      ok: 204,
    },
  },

  // ── Consultas ──────────────────────────────────────────────────────────────────────────
  "api/w/[slug]/queries/run": { POST: bothForms(200) },
  "api/w/[slug]/queries/estimate": { POST: bothForms(200) },
  "api/w/[slug]/queries/jobs": { POST: bothForms(202) },
  "api/w/[slug]/queries/jobs/[jobId]": {
    GET: plain200(SAME_SOURCE, (ids) => ({ params: { jobId: ids.jobId } })),
  },
  "api/w/[slug]/queries/jobs/[jobId]/cancel": {
    POST: ok200((ids) => ({ params: { jobId: ids.jobId } })),
  },
  "api/w/[slug]/queries/runs": {
    GET: {
      call: (ids) => ({ query: { connectionId: ids.connectionId } }),
      ok: 200,
      filters: ["connectionId"],
      // Quien ve las ejecuciones de todas las personas ve el nombre de quien la pidió; con solo
      // query.edit se ven las propias, sin nombre.
      shows: "owner",
      // La consulta larga de la dueña deja su ejecución en el historial.
      world: ["jobId"],
    },
  },
};

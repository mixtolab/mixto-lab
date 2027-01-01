/**
 * How each workspace route is called with a valid request (ADR 0136): the parts of the address,
 * what comes after `?` and the body, and what it answers to whoever has the permission. The
 * permission test uses the same recipe for each case (without session, another workspace, without
 * the permission, only that permission), so the rejection never comes from a badly built request:
 * the owner of a workspace, with the same recipe, has to receive what `ok` says.
 *
 * A route or method declared in `permisos.ts` without its recipe here goes red.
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
  /** What it answers to whoever has the permission. */
  readonly ok: number;
  /**
   * The ids that only filter a list: with that of another workspace the list answers fine and
   * empty. What is looked at then is that it brings nothing of that other workspace.
   */
  readonly filters?: readonly IdKey[];
  /** A response in parts that ends well says how: if not, the request was not valid. */
  readonly done?: (text: string) => boolean;
  /**
   * What the workspace has to have even if the recipe does not name it: a list with nothing of the
   * workspace does not show whether it filters.
   */
  readonly world?: readonly IdKey[];
  /**
   * The response of whoever can brings the placeholder of their workspace. That way a list that
   * showed that of another workspace is noticed, and an empty one does not pass for good. `always`:
   * to the owner and to whoever has only the permission; `owner`: only to the owner, when with only
   * the permission less is seen (their own, without names).
   */
  readonly shows?: "always" | "owner";
  /**
   * Why the response brings nothing of the workspace's own, when it does not. A read (`GET`) and
   * every recipe that names no id say `shows` or this: without an id to cross, the only thing that
   * proves the workspace filter is that the response brings its own and not the other's. Without
   * either, the declaration goes red: a list of something the world does not build does not pass in
   * silence.
   */
  readonly showsNothing?: string;
  /** When the route accepts several request forms, which one this is: each is tested apart. */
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
/** A cursor valid for the list of datasets without policy: from before the first. */
const FIRST_OPEN_PAGE = Buffer.from(JSON.stringify(["", uuidv7()]), "utf8").toString("base64url");
/** The fingerprint of a dataset without access policy: what whoever saw it empty sends. */
const NO_POLICY_REVISION = datasetAccessRevision({ rows: [], columns: [] });

/** The last line of a response in parts, read as the screen reads it, is that of `done`. */
const endsDone = (text: string): boolean =>
  parseLoadEvent(text.trim().split("\n").at(-1) ?? "")?.type === "done";

/** The same for the refresh of a saved dataset. */
const savedDone = (text: string): boolean =>
  parseSavedEvent(text.trim().split("\n").at(-1) ?? "")?.type === "done";

const ok200 = (call: (ids: Ids) => RouteCall): Recipe => ({ call, ok: 200 });
/**
 * A read that responds 200 and brings something of the workspace: a list, or the object it names.
 */
const shows200 = (call: (ids: Ids) => RouteCall): Recipe => ({ call, ok: 200, shows: "always" });
/** One that responds 200 with nothing of the workspace's own, and says why. */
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

/** A table of the sample source that no dataset reads. */
const CUSTOMERS = ["tienda", "clientes"];

/** A table is one that is here or one of a source: each is read by another path. */
const eachTable = (ok: number): readonly Recipe[] => [
  {
    form: "dataset",
    call: (ids) => ({ body: { table: { datasetId: ids.datasetId } } }),
    ok,
  },
  {
    form: "source",
    call: (ids) => ({ body: { table: { connectionId: ids.connectionId, path: CUSTOMERS } } }),
    ok,
  },
];

/**
 * The two ways of asking for a query (`runBodySchema`): a published dataset or a loose query on a
 * connection. Each reads its object by another path, so each is crossed apart.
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

/** A recipe, or one for each request form the route accepts. */
export type Recipes = Recipe | readonly Recipe[];

/** The recipes of a route and a method, always as a list. */
export const recipesOf = (entry: Recipes | undefined): readonly Recipe[] =>
  entry === undefined ? [] : "call" in entry ? [entry] : entry;

export const RECIPES: Readonly<Record<string, Partial<Record<HttpMethod, Recipes>>>> = {
  // ── Cache ──────────────────────────────────────────────────────────────────────────────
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

  // ── Catalog ────────────────────────────────────────────────────────────────────────────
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

  // ── Connections ────────────────────────────────────────────────────────────────────────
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
    // Testing some data on a saved connection: what is not written comes from the saved one.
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

  // ── Uploaded files and loaded tables ───────────────────────────────────────────────────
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
        // It is reloaded on top of the table that is already there: replacing asks for its same
        // name.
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

  // ── Source resources ───────────────────────────────────────────────────────────────────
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
  "api/w/[slug]/bring": {
    GET: shows200(() => ({})),
    // The dataset of the test world says no columns, so nothing is joined with it: that the other end
    // and its model are of the workspace is tested in bring.test.ts.
    POST: {
      call: (ids) => ({ body: { table: { connectionId: ids.connectionId, path: CUSTOMERS } } }),
      ok: 201,
    },
  },
  "api/w/[slug]/bring/table": { POST: eachTable(200) },
  "api/w/[slug]/bring/joins": {
    POST: [
      ...eachTable(200),
      {
        form: "beside a model",
        call: (ids) => ({
          body: {
            table: { connectionId: ids.connectionId, path: CUSTOMERS },
            modelId: ids.modelId,
          },
        }),
        ok: 200,
        // The model only says which tables are looked at first.
        filters: ["modelId"],
        shows: "always",
      },
    ],
  },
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
  "api/w/[slug]/datasets/[datasetId]/draft/keep": {
    POST: plain200(
      "Escribe la condición en la consulta que trae el pedido: no lee nada guardado.",
      (ids) => ({
        params: { datasetId: ids.datasetId },
        body: {
          query: SAMPLE_QUERY,
          looks: [{ kind: "values", column: "estado", type: "text", values: ["a"] }],
        },
      }),
    ),
  },
  "api/w/[slug]/datasets/[datasetId]/usages": {
    GET: plain200(
      "Hoy nada usa un dataset (las páginas llegan en F2) y responde vacío. Cuando algo lo use, pasa a shows.",
      (ids) => ({ params: { datasetId: ids.datasetId } }),
    ),
  },
  "api/w/[slug]/datasets/[datasetId]/impact": {
    GET: plain200(
      "Publicar el borrador, igual a lo publicado, no rompe nada y responde vacío (ADR 0358).",
      (ids) => ({ params: { datasetId: ids.datasetId } }),
    ),
  },
  "api/w/[slug]/datasets/[datasetId]/access": {
    // The record names the dataset connection, which carries the workspace placeholder.
    GET: shows200((ids) => ({ params: { datasetId: ids.datasetId } })),
    // The dataset of the world has no policy: the fingerprint of the empty policy and the same
    // empty list are sent, so the request is valid as many times as it is repeated and leaves
    // nothing marked.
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
  "api/w/[slug]/datasets/[datasetId]/profile": {
    POST: ok200((ids) => ({ params: { datasetId: ids.datasetId }, body: { asked: true } })),
  },
  "api/w/[slug]/datasets/[datasetId]/versions": {
    GET: shows200((ids) => ({ params: { datasetId: ids.datasetId } })),
    POST: {
      // Saves the draft of whoever asks: theirs, with changes since the last version.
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

  // ── Data models ────────────────────────────────────────────────────────────────────────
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
  "api/w/[slug]/models/[modelId]/impact": {
    GET: plain200(
      "Publicar el borrador, igual a lo publicado, no rompe nada y responde vacío (ADR 0358).",
      (ids) => ({ params: { modelId: ids.modelId } }),
    ),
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
    POST: {
      call: (ids) => ({
        params: { modelId: ids.modelId },
        body: {
          measures: {
            _doble: {
              kind: "formula",
              label: "Doble",
              formula: {
                kind: "call",
                fn: "multiply",
                args: [
                  { kind: "measure", name: "pedidos" },
                  { kind: "value", type: "integer", value: "2" },
                ],
              },
            },
          },
        },
      }),
      ok: 201,
    },
  },
  "api/w/[slug]/models/[modelId]/query": {
    // The test connector does not group at the source: whoever can ask gets as far as the engine,
    // which asks for copies (409). The figures are tested against Postgres in model-query.test.ts.
    POST: {
      call: (ids) => ({ params: { modelId: ids.modelId }, body: { measures: ["pedidos"] } }),
      ok: 409,
    },
  },
  "api/w/[slug]/models/[modelId]/preview": {
    // As in the query, whoever can ask gets as far as the engine.
    POST: {
      call: (ids) => ({
        params: { modelId: ids.modelId },
        body: { document: modelDocumentOf(ids.datasetId, "Otra"), measures: ["pedidos"] },
      }),
      ok: 409,
    },
  },
  "api/w/[slug]/models/[modelId]/figures": {
    // As in the query, whoever can ask gets as far as the engine.
    POST: {
      call: (ids) => ({
        params: { modelId: ids.modelId },
        body: { measures: ["pedidos"], unasked: false },
      }),
      ok: 409,
    },
  },
  "api/w/[slug]/models/[modelId]/pages": {
    GET: plain200("No page of the test world draws anything of the model.", (ids) => ({
      params: { modelId: ids.modelId },
    })),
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
          // The measure of the test world counts rows: its figure does not depend on the currency.
          workspaceSettings: { timezone: "Etc/UTC", weekStart: 1 },
        },
      }),
      ok: 204,
    },
    DELETE: { call: (ids) => ({ params: { modelId: ids.modelId, measure: "pedidos" } }), ok: 204 },
  },

  // ── Pages ──────────────────────────────────────────────────────────────────────────────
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
    // The published one of the world has no widgets: whoever can see the page passes the door and
    // receives the 400 of a widget that is not there; whoever cannot, the rejection. The image
    // actually served is tested by `page-images.test.ts` and the walkthrough
    // `imagenes-de-otro-origen.spec.ts`.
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
  "api/w/[slug]/pages/[pageId]/opened": {
    POST: {
      call: (ids) => ({ params: { pageId: ids.pageId }, body: { readyMs: 420 } }),
      ok: 204,
    },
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
  "api/w/[slug]/pages/[pageId]/draft": {
    POST: plain200("Responde solo sobre el documento que trae el pedido.", (ids) => ({
      params: { pageId: ids.pageId },
      body: { document: emptyPage, search: "" },
    })),
  },
  "api/w/[slug]/pages/[pageId]/draft/data": {
    POST: plain200("El documento no tiene widgets: la respuesta por partes sale vacía.", (ids) => ({
      params: { pageId: ids.pageId },
      body: { protocol: 1, document: emptyPage, variables: {}, widgets: [] },
    })),
  },
  "api/w/[slug]/pages/[pageId]/versions/[versionId]/publish": {
    POST: ok200((ids) => ({
      params: { pageId: ids.pageId, versionId: ids.unpublishedPageVersionId },
    })),
  },

  // ── Comparison rules ───────────────────────────────────────────────────────────────────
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

  // ── Requests about the data ───────────────────────────────────────────────────────────
  "api/w/[slug]/data-requests": {
    // Whoever only uses the data sees theirs: the one of the owner is seen by who decides.
    GET: { call: () => ({}), ok: 200, shows: "owner", world: ["dataRequestId"] },
    POST: {
      call: (ids) => ({
        body: {
          kind: "change",
          note: "Falta una columna",
          about: { kind: "dataset", id: ids.datasetId },
        },
      }),
      ok: 201,
    },
  },
  "api/w/[slug]/data-requests/[requestId]": {
    PATCH: ok200((ids) => ({
      params: { requestId: ids.dataRequestId },
      body: { state: "declined", answer: "No por ahora" },
    })),
    DELETE: { call: (ids) => ({ params: { requestId: ids.dataRequestId } }), ok: 204 },
  },

  // ── Queries ────────────────────────────────────────────────────────────────────────────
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
      // Whoever sees the runs of all people sees the name of who asked for it; with only query.edit
      // the own ones are seen, without name.
      shows: "owner",
      // The owner's long query leaves its run in the history.
      world: ["jobId"],
    },
  },
};

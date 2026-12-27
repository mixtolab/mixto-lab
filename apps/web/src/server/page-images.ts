/**
 * Las imágenes de una página publicada (ADR 0212). La ruta nunca recibe una dirección: recibe qué
 * opción de imagen de qué widget (y de qué fila), y la dirección sale de aquí, del documento
 * publicado o del resultado de los datos, con los permisos de quien mira.
 */
import { createHash } from "node:crypto";
import type { ConnectorNetwork } from "@mixto/connectors";
import { type Actor, AppError, isAppError, type PageWidget } from "@mixto/core";
import type { Cache, FileStore } from "@mixto/platform";
import { resolveWidgetOptions } from "@mixto/widgets";
import {
  type FetchedImage,
  fetchImage,
  IMAGE_FAILURES,
  IMAGE_TYPES,
  type ImageFailure,
  type ImageType,
  imageFailure,
} from "./image-fetch";
import type { ImageFetches } from "./image-fetch-slots";
import type { PageDataOptions } from "./page-data";
import { pageDataProvider } from "./page-data";
import { openPageData } from "./page-viewer";
import type { PageDeps, PageTarget } from "./pages";
import type { QueryRunDeps } from "./query-run";

/** Cuánto vale la copia de una imagen. */
export const IMAGE_COPY_TTL_MS = 60 * 60_000;
/** Cuánto se recuerda que una dirección no se pudo traer. */
export const IMAGE_FAILURE_TTL_MS = 5 * 60_000;
/** La carpeta de las copias en el almacén de archivos. */
export const IMAGE_COPY_FOLDER = "image-copies/";

export interface ImageAsk {
  readonly versionId: string;
  readonly widget: string;
  /** El camino concreto de la opción: `image`, `columns.2.image`. */
  readonly image: string;
  readonly row?: number | undefined;
  readonly variables?: Readonly<Record<string, unknown>> | undefined;
}

const invalid = (reason: string) =>
  new AppError("validation_failed", "The request names an image it cannot ask for", {
    details: { reason },
  });

/** Si el camino concreto calza con uno declarado: `*` vale por un número o una clave. */
function matches(declared: string, concrete: readonly string[]): boolean {
  const parts = declared.split(".");
  return parts.length === concrete.length && parts.every((p, i) => p === "*" || p === concrete[i]);
}

/** El valor en ese camino, sin pasar por lo heredado. */
function valueAt(root: unknown, path: readonly string[]): unknown {
  let node: unknown = root;
  for (const key of path) {
    if (Array.isArray(node)) {
      if (!/^(0|[1-9][0-9]{0,4})$/.test(key)) return undefined;
      node = node[Number(key)];
    } else if (node !== null && typeof node === "object" && Object.hasOwn(node, key)) {
      node = Reflect.get(node, key);
    } else {
      return undefined;
    }
  }
  return node;
}

function fieldOf(value: unknown): string | null {
  if (value === null || typeof value !== "object") return null;
  const kind: unknown = Reflect.get(value, "kind");
  const field: unknown = Reflect.get(value, "field");
  return kind === "field" && typeof field === "string" ? field : null;
}

/**
 * La dirección de la imagen pedida, leída como la vería quien mira. Pasa por la misma puerta que
 * la ruta de datos (`openPageData`): una página que no ve es `not_found`.
 */
export async function imageUrlFor(
  pageDeps: PageDeps,
  queryDeps: QueryRunDeps,
  actor: Actor,
  target: PageTarget,
  ask: ImageAsk,
  data: Pick<PageDataOptions, "parallel" | "signal" | "registerDenied" | "runner">,
): Promise<string> {
  const open = await openPageData(pageDeps, actor, target, {
    versionId: ask.versionId,
    widgets: [ask.widget],
    ...(ask.variables === undefined ? {} : { variables: ask.variables }),
    strict: true,
    // La dirección escrita por el autor puede estar en un widget sin datos (el de imagen).
    withoutData: true,
  });
  const widget: PageWidget | undefined = open.widgets[0];
  if (widget === undefined) throw invalid("unknown_widget");
  const version = pageDeps.widgets.get(widget.type)?.versions[widget.typeVersion];
  const path = ask.image.split(".");
  if (!version?.images?.some((declared) => matches(declared, path))) {
    throw invalid("unknown_image");
  }
  const value = valueAt(resolveWidgetOptions(pageDeps.widgets, widget), path);
  if (typeof value === "string") {
    // La escribió el autor: no hay fila que elegir.
    if (ask.row !== undefined) throw invalid("bad_row");
    return value;
  }
  const field = fieldOf(value);
  if (field === null) throw invalid("unknown_image");
  if (ask.row === undefined || widget.data === undefined) throw invalid("bad_row");
  // Los datos del widget como los calcula la ruta de datos, con los permisos de quien mira: casi
  // siempre los da la caché de resultados, que el visor acaba de llenar.
  const provide = pageDataProvider(queryDeps, actor, target.workspaceId, data);
  for await (const part of provide({ page: open.page, widgets: [widget] })) {
    if (part.widget !== widget.id) continue;
    if (part.status === "forbidden") throw new AppError("forbidden", "The data is not visible");
    if (part.status !== "ok") {
      throw new AppError(part.code === "source_error" ? "source_error" : "internal", "No data", {
        details: { reason: "data_failed" },
      });
    }
    const { columns, rows } = part.data.main;
    const index = columns.findIndex((c) => c.name === field);
    const column = columns[index];
    const cell = rows[ask.row]?.[index];
    if (column === undefined || column.masked === true || typeof cell !== "string") {
      throw invalid("bad_row");
    }
    return cell;
  }
  throw new AppError("internal", "The widget data did not come back");
}

// ── La copia ───────────────────────────────────────────────────────────────────────────

type CopyEntry =
  | { readonly type: ImageType; readonly size: number }
  | { readonly failure: ImageFailure };

const digestOf = (url: string) => createHash("sha256").update(url).digest("hex");
const metaKey = (workspaceId: string, digest: string) => `image-copy:${workspaceId}:${digest}`;
/** El almacén pide un nombre con extensión: la copia es `<sha256>.img`, sea del tipo que sea. */
const COPY_EXTENSION = ".img";
const fileKey = (workspaceId: string, digest: string) =>
  `${IMAGE_COPY_FOLDER}${workspaceId}/${digest}${COPY_EXTENSION}`;
/** El espacio y la huella de una copia por su llave, o `null` si no es una copia. */
function copyOf(key: string): { workspaceId: string; digest: string } | null {
  const [workspaceId, name, ...rest] = key.slice(IMAGE_COPY_FOLDER.length).split("/");
  const digest = name?.endsWith(COPY_EXTENSION) ? name.slice(0, -COPY_EXTENSION.length) : "";
  if (!workspaceId || rest.length > 0 || !/^[0-9a-f]{64}$/.test(digest)) return null;
  return { workspaceId, digest };
}

function entryOf(value: unknown): CopyEntry | null {
  if (value === null || typeof value !== "object") return null;
  const type: unknown = Reflect.get(value, "type");
  const size: unknown = Reflect.get(value, "size");
  const failure: unknown = Reflect.get(value, "failure");
  const known = IMAGE_TYPES.find((t) => t === type);
  if (known !== undefined && typeof size === "number") return { type: known, size };
  const failed = IMAGE_FAILURES.find((f) => f === failure);
  return failed === undefined ? null : { failure: failed };
}

export interface ImageCopyDeps {
  readonly cache: Cache;
  readonly files: FileStore;
  readonly network: ConnectorNetwork;
  /** Los topes de descargas a la vez y la junta de pedidos iguales (`image-fetch-slots.ts`). */
  readonly fetches: ImageFetches;
}

export interface ImageCopyAsk {
  /** Quien pide (`userId`): su tope de descargas a la vez. */
  readonly person: string;
  /** La señal de quien pide: si se va, deja de esperar. */
  readonly signal?: AbortSignal | undefined;
}

/** La copia vigente, `null` si no hay, o el rechazo recordado. */
async function keptCopy(
  deps: Pick<ImageCopyDeps, "cache" | "files">,
  workspaceId: string,
  digest: string,
): Promise<FetchedImage | null> {
  const entry = entryOf(await deps.cache.get(metaKey(workspaceId, digest)));
  if (entry === null) return null;
  if ("failure" in entry) throw imageFailure(entry.failure);
  const body = await deps.files.get(fileKey(workspaceId, digest));
  // Sin el archivo (la limpieza lo borró entre medio), se vuelve a traer.
  return body !== undefined && body.byteLength === entry.size ? { type: entry.type, body } : null;
}

/**
 * La imagen de `url` para el espacio: la copia si sigue vigente, o la trae y la guarda. Un rechazo
 * se recuerda `IMAGE_FAILURE_TTL_MS` y vuelve a lanzarse igual. La descarga pasa por los topes de
 * `deps.fetches`, y dos pedidos iguales a la vez esperan la misma.
 */
export async function imageCopy(
  deps: ImageCopyDeps,
  workspaceId: string,
  url: string,
  ask: ImageCopyAsk,
): Promise<FetchedImage> {
  const digest = digestOf(url);
  const kept = await keptCopy(deps, workspaceId, digest);
  if (kept !== null) return kept;
  return deps.fetches.run(`${workspaceId}:${digest}`, ask.person, ask.signal, async (signal) => {
    // Entre la primera mirada y tener lugar, otra descarga de la misma imagen pudo terminar.
    const again = await keptCopy(deps, workspaceId, digest);
    if (again !== null) return again;
    let fetched: FetchedImage;
    try {
      fetched = await fetchImage(deps.network, url, { signal });
    } catch (error) {
      const reason: unknown = isAppError(error) ? error.details.reason : undefined;
      const failure = IMAGE_FAILURES.find((f) => f === reason);
      // Ya nadie la esperaba: eso no dice nada de la dirección.
      if (failure !== undefined && !signal.aborted) {
        await deps.cache.set(
          metaKey(workspaceId, digest),
          { failure },
          { ttlMs: IMAGE_FAILURE_TTL_MS },
        );
      }
      throw error;
    }
    // Primero el archivo y después lo que dice de él: quien lee la entrada encuentra el archivo.
    await deps.files.put(fileKey(workspaceId, digest), fetched.body);
    await deps.cache.set(
      metaKey(workspaceId, digest),
      { type: fetched.type, size: fetched.body.byteLength },
      { ttlMs: IMAGE_COPY_TTL_MS },
    );
    return fetched;
  });
}

/**
 * Borra las copias cuya entrada en la caché ya venció. La llama la tarea de cada hora. Una copia
 * que se escribe mientras corre puede borrarse antes de su entrada: la próxima vista la trae otra
 * vez (`imageCopy` no confía en un archivo sin entrada).
 */
export async function sweepImageCopies(
  deps: Pick<ImageCopyDeps, "cache" | "files">,
  signal?: AbortSignal,
): Promise<{ readonly kept: number; readonly deleted: number }> {
  let kept = 0;
  let deleted = 0;
  for (const file of await deps.files.list(IMAGE_COPY_FOLDER)) {
    if (signal?.aborted) break;
    const copy = copyOf(file.key);
    const entry =
      copy === null ? null : entryOf(await deps.cache.get(metaKey(copy.workspaceId, copy.digest)));
    if (entry !== null && "type" in entry) {
      kept++;
      continue;
    }
    await deps.files.delete(file.key);
    deleted++;
  }
  return { kept, deleted };
}

/**
 * The images of a published page (ADR 0212). The route never receives an address: it receives which
 * image option of which widget (and of which row), and the address comes from here, from the
 * published document or from the data result, with the permissions of whoever looks.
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

/** How long the copy of an image holds. */
export const IMAGE_COPY_TTL_MS = 60 * 60_000;
/** How long it is remembered that an address could not be fetched. */
export const IMAGE_FAILURE_TTL_MS = 5 * 60_000;
/** The folder of the copies in the file store. */
export const IMAGE_COPY_FOLDER = "image-copies/";

export interface ImageAsk {
  readonly versionId: string;
  readonly widget: string;
  /** The concrete path of the option: `image`, `columns.2.image`. */
  readonly image: string;
  readonly row?: number | undefined;
  readonly variables?: Readonly<Record<string, unknown>> | undefined;
}

const invalid = (reason: string) =>
  new AppError("validation_failed", "The request names an image it cannot ask for", {
    details: { reason },
  });

/** Whether the concrete path matches a declared one: `*` stands for a number or a key. */
function matches(declared: string, concrete: readonly string[]): boolean {
  const parts = declared.split(".");
  return parts.length === concrete.length && parts.every((p, i) => p === "*" || p === concrete[i]);
}

/** The value at that path, without passing through what is inherited. */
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
 * The address of the requested image, read as whoever looks would see it. It passes through the
 * same door as the data route (`openPageData`): a page they do not see is `not_found`.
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
    // The address written by the author may be in a widget without data (the image one).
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
    // The author wrote it: there is no row to choose.
    if (ask.row !== undefined) throw invalid("bad_row");
    return value;
  }
  const field = fieldOf(value);
  if (field === null) throw invalid("unknown_image");
  if (ask.row === undefined || widget.data === undefined) throw invalid("bad_row");
  // The widget data as the data route calculates them, with the permissions of whoever looks:
  // almost always the result cache gives them, which the viewer has just filled.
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

// ── The copy ───────────────────────────────────────────────────────────────────────────

type CopyEntry =
  | { readonly type: ImageType; readonly size: number }
  | { readonly failure: ImageFailure };

const digestOf = (url: string) => createHash("sha256").update(url).digest("hex");
const metaKey = (workspaceId: string, digest: string) => `image-copy:${workspaceId}:${digest}`;
/** The store asks for a name with an extension: the copy is `<sha256>.img`, whatever type it is. */
const COPY_EXTENSION = ".img";
const fileKey = (workspaceId: string, digest: string) =>
  `${IMAGE_COPY_FOLDER}${workspaceId}/${digest}${COPY_EXTENSION}`;
/** The workspace and fingerprint of a copy by its key, or `null` if it is not a copy. */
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
  /**
   * The caps of downloads at once and the joining of identical requests (`image-fetch-slots.ts`).
   */
  readonly fetches: ImageFetches;
}

export interface ImageCopyAsk {
  /** Whoever asks (`userId`): their cap of downloads at once. */
  readonly person: string;
  /** The signal of whoever asks: if they leave, they stop waiting. */
  readonly signal?: AbortSignal | undefined;
}

/** The current copy, `null` if there is none, or the remembered rejection. */
async function keptCopy(
  deps: Pick<ImageCopyDeps, "cache" | "files">,
  workspaceId: string,
  digest: string,
): Promise<FetchedImage | null> {
  const entry = entryOf(await deps.cache.get(metaKey(workspaceId, digest)));
  if (entry === null) return null;
  if ("failure" in entry) throw imageFailure(entry.failure);
  const body = await deps.files.get(fileKey(workspaceId, digest));
  // Without the file (the cleanup deleted it in between), it is fetched again.
  return body !== undefined && body.byteLength === entry.size ? { type: entry.type, body } : null;
}

/**
 * The image of `url` for the workspace: the copy if it still holds, or it fetches and saves it. A
 * rejection is remembered for `IMAGE_FAILURE_TTL_MS` and thrown again the same. The download passes
 * through the caps of `deps.fetches`, and two identical requests at once wait for the same one.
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
    // Between the first look and having a slot, another download of the same image may have
    // finished.
    const again = await keptCopy(deps, workspaceId, digest);
    if (again !== null) return again;
    let fetched: FetchedImage;
    try {
      fetched = await fetchImage(deps.network, url, { signal });
    } catch (error) {
      const reason: unknown = isAppError(error) ? error.details.reason : undefined;
      const failure = IMAGE_FAILURES.find((f) => f === reason);
      // Nobody was waiting for it anymore: that says nothing about the address.
      if (failure !== undefined && !signal.aborted) {
        await deps.cache.set(
          metaKey(workspaceId, digest),
          { failure },
          { ttlMs: IMAGE_FAILURE_TTL_MS },
        );
      }
      throw error;
    }
    // First the file and then what it says about it: whoever reads the entry finds the file.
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
 * Deletes the copies whose cache entry already expired. The hourly task calls it. A copy written
 * while it runs may be deleted before its entry: the next view fetches it again (`imageCopy` does
 * not trust a file without an entry).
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

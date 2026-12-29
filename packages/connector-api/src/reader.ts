/**
 * Reading a resource: asking for the pages one by one, flattening their records and delivering them
 * in batches.
 *
 * - The first page is requested on opening the read, because the columns come from it. The others
 *   are requested as the reader asks for batches: no more than one page is kept at a time.
 * - Each page is a request. A read never makes more than `maxPages`: past that cap it stops with a
 *   `limit_exceeded` class error, instead of endlessly asking a service that ignores pagination. A
 *   cursor or a link already requested, or a page equal to the previous one, cuts earlier:
 *   requesting them again would deliver repeated rows.
 * - Addresses the service gives (`next_url`) are accepted only if they are of the same origin as
 *   the service address: the credential travels in each request.
 * - Reading stops on reaching the row or byte cap. Cancelling cuts the request in progress and asks
 *   for no more.
 */
import { createHash } from "node:crypto";
import {
  type ColumnInfo,
  cursorFromBatches,
  type ExecutionLimits,
  type ResultCursor,
  type Row,
  SourceError,
} from "@mixto/connectors";
import {
  type ColumnPlan,
  encodeRecord,
  overridesOf,
  type PlainObject,
  parseJson,
  planColumns,
  recordsAt,
  UnsafeInteger,
  valueAt,
} from "./records";
import {
  type Body,
  discardBody,
  MAX_RESPONSE_BYTES,
  noteUnavailable,
  readBody,
  type Service,
  send,
  statusError,
  type Underlying,
} from "./service";
import { type ResourceSettings, serviceUrl } from "./settings";

interface Page {
  readonly records: PlainObject[];
}

function budgetError(maxBytesRead: number): SourceError {
  return new SourceError("limit_exceeded", "The read went over the limit of bytes", {
    sourceMessage: `the read went over ${maxBytesRead} bytes`,
  });
}

function loopError(): SourceError {
  return new SourceError("configuration", "The service keeps answering the same page");
}

/** A short fingerprint of a text: it is stored instead of the text, which may be long. */
function fingerprint(text: string): string {
  return createHash("sha256").update(text).digest("base64");
}

/** Walks the pages of a resource, one at a time. */
class PageWalker {
  private requests = 0;
  private bytes = 0;
  private finished = false;
  /** What is asked for next: pages by number or offset already carry it. */
  private cursor: string | null = null;
  private nextUrl: URL | null = null;
  private offset = 0;
  /** The fingerprint of the previous page, if it brought records. */
  private lastPage: string | null = null;
  /** The fingerprints of the cursors and links already requested. */
  private readonly seen = new Set<string>();
  private readonly firstUrl: URL;

  constructor(
    private readonly service: Service,
    private readonly resource: ResourceSettings,
    private readonly maxBytesRead: number | undefined,
    private readonly signal: AbortSignal,
  ) {
    this.firstUrl = serviceUrl(service.settings.base, resource.path);
  }

  get bytesRead(): number {
    return this.bytes;
  }

  get done(): boolean {
    return this.finished;
  }

  private urlOfNext(): URL {
    const { pagination } = this.resource;
    const url = new URL(this.nextUrl ?? this.firstUrl);
    // An address the service gave already brings its parameters: nothing is added to it.
    if (this.nextUrl !== null) return url;
    for (const [key, value] of this.resource.fixed) url.searchParams.append(key, value);
    const index = this.requests;
    switch (pagination.style) {
      case "page":
        url.searchParams.set(pagination.pageSizeParam, String(pagination.pageSize));
        url.searchParams.set(pagination.pageParam, String(pagination.firstPage + index));
        break;
      case "offset":
        url.searchParams.set(pagination.pageSizeParam, String(pagination.pageSize));
        url.searchParams.set(pagination.offsetParam, String(this.offset));
        break;
      case "cursor":
        url.searchParams.set(pagination.pageSizeParam, String(pagination.pageSize));
        if (this.cursor !== null) url.searchParams.set(pagination.cursorParam, this.cursor);
        break;
      default:
        break;
    }
    return url;
  }

  /** The next page, or `null` when there are no more. An empty page is not a page. */
  async next(): Promise<Page | null> {
    while (!this.finished) {
      this.signal.throwIfAborted();
      if (this.requests >= this.resource.maxPages) {
        throw new SourceError("limit_exceeded", "The read needs more requests than the limit", {
          sourceMessage: `the read stopped after ${this.resource.maxPages} requests`,
        });
      }
      const url = this.urlOfNext();
      this.requests += 1;
      const response = await send(this.service, url, "GET", this.signal);
      if (response.status < 200 || response.status > 299) {
        await discardBody(response);
        const { path } = this.resource;
        const what = this.requests === 1 ? path : `${path} (page ${this.requests})`;
        throw statusError(this.service, response, "GET", what);
      }
      const body = await this.readWithinBudget(response);
      this.bytes += body.bytes;
      const root = response.status === 204 ? null : parseJson(body.text);
      const records = recordsAt(root, this.resource.recordsPath);
      this.advance(root, records.length, records.length > 0 ? fingerprint(body.text) : null, url);
      if (records.length > 0) return { records };
    }
    return null;
  }

  /**
   * Reads the body with the budget that is left: the lesser of the cap of one response and what
   * remains of the read budget. It is cut at the first chunk that goes over, so a page that does
   * not fit consumes no more than the limit allowed (plus that chunk).
   *
   * The cap of one response is never removed: the budget only lowers it, and only when there is
   * less left. The question is asked like this (`left < MAX_RESPONSE_BYTES`) so that a budget that
   * is not a number, which the contract does not check, falls on the side of the cap and not on
   * that of reading without limit.
   */
  private async readWithinBudget(response: Response): Promise<Body> {
    const { maxBytesRead, signal } = this;
    const onCut = (underlying: Underlying) => noteUnavailable(this.service.log, "body", underlying);
    if (maxBytesRead !== undefined) {
      const left = maxBytesRead - this.bytes;
      if (left < MAX_RESPONSE_BYTES) {
        const overBudget = () => budgetError(maxBytesRead);
        return readBody(response, Math.max(0, left), signal, overBudget, onCut);
      }
    }
    return readBody(response, MAX_RESPONSE_BYTES, signal, undefined, onCut);
  }

  /**
   * Decides whether there is another page and what to ask for it. `page` is the fingerprint of one
   * with records.
   */
  private advance(root: unknown, count: number, page: string | null, url: URL): void {
    const { pagination } = this.resource;
    if (page !== null && page === this.lastPage) throw loopError();
    this.lastPage = page;
    switch (pagination.style) {
      case "none":
        this.finished = true;
        return;
      case "page":
      case "offset":
        // An empty page is the end. A service that gives fewer than asked may go on.
        this.offset += count;
        if (count === 0) this.finished = true;
        return;
      case "cursor": {
        const next = valueAt(root, pagination.nextPath);
        if (next === null || next === undefined || next === "") {
          this.finished = true;
          return;
        }
        let cursor: string;
        if (typeof next === "string" || typeof next === "number") cursor = String(next);
        else if (next instanceof UnsafeInteger) cursor = next.digits;
        else throw new SourceError("configuration", "The next cursor is not text or a number");
        this.remember(`cursor:${cursor}`);
        this.cursor = cursor;
        return;
      }
      case "next_url": {
        const next = valueAt(root, pagination.nextPath);
        if (next === null || next === undefined || next === "") {
          this.finished = true;
          return;
        }
        if (typeof next !== "string") {
          throw new SourceError("configuration", "The next page link is not text");
        }
        this.nextUrl = this.sameService(next, url);
        if (this.nextUrl.href === this.firstUrl.href) throw loopError();
        this.remember(`link:${this.nextUrl.href}`);
        return;
      }
    }
  }

  /**
   * Notes a cursor or a link. If it was already requested, the service is going in circles: it is
   * cut.
   */
  private remember(key: string): void {
    const print = fingerprint(key);
    if (this.seen.has(print)) throw loopError();
    this.seen.add(print);
  }

  /** An address the service gave, as long as it is of the same origin as its address. */
  private sameService(link: string, from: URL): URL {
    let url: URL;
    try {
      url = new URL(link, from);
    } catch {
      throw new SourceError("configuration", "The next page link is not a valid address");
    }
    if (url.origin !== this.service.settings.base.origin) {
      // The address is not named: it may carry a credential.
      throw new SourceError("configuration", "The next page link points to another server");
    }
    return url;
  }
}

export interface ReadOptions {
  readonly service: Service;
  readonly resource: ResourceSettings;
  readonly typeOverrides: Readonly<Record<string, unknown>> | undefined;
  readonly limits: ExecutionLimits;
  readonly signal: AbortSignal;
  /** Called once, on closing the result. */
  readonly onClose: () => void;
}

function chunked<T>(items: readonly T[], size: number): T[][] {
  const parts: T[][] = [];
  for (let at = 0; at < items.length; at += size) parts.push(items.slice(at, at + size));
  return parts;
}

/** Opens the read of a resource: asks for the first page and delivers the result in batches. */
export async function readResource(options: ReadOptions): Promise<ResultCursor> {
  const { service, resource, limits } = options;
  // Closing the result cuts whatever is left in progress, and cancelling the call too.
  const own = new AbortController();
  const signal = AbortSignal.any([options.signal, own.signal]);
  const walker = new PageWalker(service, resource, limits.maxBytesRead, signal);
  let first: Page | null;
  let plan: ColumnPlan;
  try {
    first = await walker.next();
    plan = planColumns(
      first?.records ?? [],
      resource.flattenDepth,
      overridesOf(options.typeOverrides),
    );
  } catch (error) {
    own.abort();
    options.onClose();
    throw error;
  }
  const columns: readonly ColumnInfo[] = plan.columns;
  const maxBatch = Math.max(1, limits.maxBatchRows);

  async function* batches(): AsyncGenerator<Row[]> {
    let delivered = 0;
    let page = first;
    while (page !== null) {
      const rows = chunked(page.records, maxBatch);
      for (const chunk of rows) {
        const left = limits.maxRows - delivered;
        if (left <= 0) return;
        const kept = chunk.length > left ? chunk.slice(0, left) : chunk;
        yield kept.map((record) => encodeRecord(record, plan));
        delivered += kept.length;
      }
      if (delivered >= limits.maxRows) return;
      page = await walker.next();
    }
  }

  const inner = cursorFromBatches(columns, batches(), {
    stats: () => ({ bytesRead: walker.bytesRead }),
    onClose: options.onClose,
  });
  return {
    columns: inner.columns,
    next: () => inner.next(),
    stats: () => inner.stats(),
    async close() {
      // Cut first: if there is a page on the way, closing the generator waits for the pending call
      // to end, and without cutting that it takes as long as the service takes.
      own.abort();
      await inner.close();
    },
  };
}

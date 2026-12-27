/**
 * Leer un recurso: pedir las páginas una a una, aplanar sus registros y entregarlos por lotes.
 *
 * - La primera página se pide al abrir la lectura, porque de ella salen las columnas. Las demás
 *   se piden a medida que quien lee pide lotes: no se guarda más de una página a la vez.
 * - Cada página es una petición. Una lectura nunca hace más de `maxPages`: pasado ese tope se
 *   detiene con un error de clase `limit_exceeded`, en vez de pedir sin fin a un servicio que
 *   ignora la paginación. Un cursor o un enlace que ya se pidió, o una página igual a la anterior,
 *   cortan antes: volver a pedirlos entregaría filas repetidas.
 * - Las direcciones que da el servicio (`next_url`) se aceptan solo si son del mismo origen que la
 *   dirección del servicio: la credencial viaja en cada petición.
 * - Se deja de leer al llegar al tope de filas o de bytes. Cancelar corta la petición en curso y
 *   no pide más.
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

/** Una huella corta de un texto: se guarda en vez del texto, que puede ser largo. */
function fingerprint(text: string): string {
  return createHash("sha256").update(text).digest("base64");
}

/** Recorre las páginas de un recurso, de a una. */
class PageWalker {
  private requests = 0;
  private bytes = 0;
  private finished = false;
  /** Lo que se pide a continuación: las páginas por número o desplazamiento ya lo llevan. */
  private cursor: string | null = null;
  private nextUrl: URL | null = null;
  private offset = 0;
  /** La huella de la página anterior, si traía registros. */
  private lastPage: string | null = null;
  /** Las huellas de los cursores y enlaces ya pedidos. */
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
    // Una dirección que dio el servicio ya trae sus parámetros: no se le suma nada.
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

  /** La página siguiente, o `null` cuando no hay más. Una página vacía no es una página. */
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
   * Lee el cuerpo con el presupuesto que queda: el menor entre el tope de una respuesta y lo que
   * falta del presupuesto de la lectura. Se corta en el primer trozo que lo pasa, así que una
   * página que no cabe no consume más de lo que el límite permitía (más ese trozo).
   *
   * El tope de una respuesta no se quita nunca: el presupuesto solo lo baja, y solo cuando le
   * queda menos. La pregunta se hace así (`left < MAX_RESPONSE_BYTES`) para que un presupuesto
   * que no es un número, que el contrato no revisa, caiga del lado del tope y no del lado de
   * leer sin límite.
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

  /** Decide si hay otra página y qué pedir para ella. `page` es la huella de una con registros. */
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
        // Una página vacía es el final. Un servicio que da menos de lo pedido puede seguir.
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

  /** Anota un cursor o un enlace. Si ya se pidió, el servicio da vueltas: se corta. */
  private remember(key: string): void {
    const print = fingerprint(key);
    if (this.seen.has(print)) throw loopError();
    this.seen.add(print);
  }

  /** Una dirección que dio el servicio, siempre que sea del mismo origen que su dirección. */
  private sameService(link: string, from: URL): URL {
    let url: URL;
    try {
      url = new URL(link, from);
    } catch {
      throw new SourceError("configuration", "The next page link is not a valid address");
    }
    if (url.origin !== this.service.settings.base.origin) {
      // No se nombra la dirección: puede traer una credencial.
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
  /** Se llama una vez, al cerrar el resultado. */
  readonly onClose: () => void;
}

function chunked<T>(items: readonly T[], size: number): T[][] {
  const parts: T[][] = [];
  for (let at = 0; at < items.length; at += size) parts.push(items.slice(at, at + size));
  return parts;
}

/** Abre la lectura de un recurso: pide la primera página y entrega el resultado por lotes. */
export async function readResource(options: ReadOptions): Promise<ResultCursor> {
  const { service, resource, limits } = options;
  // Cerrar el resultado corta lo que quede en curso, y cancelar la llamada también.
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
      // Cortar primero: si hay una página en camino, cerrar el generador espera a que termine
      // el llamado pendiente, y sin cortar eso tarda lo que tarde el servicio.
      own.abort();
      await inner.close();
    },
  };
}

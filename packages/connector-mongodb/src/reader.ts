/**
 * Leer una colección: mirar documentos para decidir las columnas, y después entregarla por lotes.
 *
 * - Todo lo de una lectura corre en una misma sesión del servidor. Cancelar la mata
 *   (`killSessions`): el servidor deja de trabajar en ese momento, y una cuenta siempre puede matar
 *   las suyas. Cortar solo la conexión no basta: el servidor sigue hasta que intenta contestar.
 * - El plazo de la lectura corta aquí aunque el servidor no conteste, y él también lo recibe, por si
 *   el corte no le llega.
 * - Nada de lo leído queda en memoria más allá del lote que se está armando.
 */
import {
  cursorFromBatches,
  type ExecutionLimits,
  type ResultCursor,
  type Row,
  SourceError,
} from "@mixto/connectors";
import type { ClientSession, FindCursor, FindOptions, MongoClient } from "mongodb";
import { CLOSE_TIMEOUT_MS, untilAborted } from "./connection";
import {
  type ColumnPlan,
  ColumnPlanner,
  decodeDocument,
  encodeDocument,
  overridesOf,
  type PlainDocument,
} from "./documents";
import { toSourceError } from "./errors";
import type { ReadFrom } from "./manifest";
import type { CollectionSettings } from "./settings";

/** Lo más que se junta en un lote, medido en lo que pesan sus documentos en la fuente. */
const MAX_BATCH_BYTES = 8 * 1024 * 1024;
/** Documentos por pedido al servidor, que además corta cada respuesta en 16 MB. */
const MAX_FETCH = 1000;
const MAX_INT32 = 2_147_483_647;

const asInt = (value: number): number =>
  Math.min(MAX_INT32, Math.max(1, Math.floor(Math.min(value, MAX_INT32))));

export interface ReadOptions {
  readonly client: MongoClient;
  readonly database: string;
  readonly readFrom: ReadFrom;
  readonly settings: CollectionSettings;
  readonly typeOverrides: Readonly<Record<string, unknown>> | undefined;
  readonly limits: ExecutionLimits;
  readonly signal: AbortSignal;
  /** Se llama una vez, cuando la lectura soltó todo. */
  readonly onClose: () => void;
  /** Recibe cada corte pedido al servidor: la conexión no se cierra antes de que salga. */
  readonly onKill: (kill: Promise<void>) => void;
}

function timedOut(): SourceError {
  return new SourceError("timeout", "The source took too long");
}

/** Los nombres que se muestran a quien se equivocó de colección. */
const SHOWN_COLLECTIONS = 30;

/** Una lectura en curso: su sesión en el servidor, su corte y lo que ha leído. */
class Reading {
  bytes = 0;
  private readonly session: ClientSession;
  private readonly own = new AbortController();
  private readonly signal: AbortSignal;
  private killed: Promise<void> | undefined;
  /** Hay un pedido sin contestar, o un cursor abierto en el servidor. */
  private busy = false;
  private cursorOpen = false;
  private readonly started = Date.now();
  private readonly onAbort = () => void this.kill();
  private readonly deadline: ReturnType<typeof setTimeout>;

  constructor(private readonly options: ReadOptions) {
    this.session = options.client.startSession({ causalConsistency: false });
    this.signal = AbortSignal.any([options.signal, this.own.signal]);
    this.signal.addEventListener("abort", this.onAbort, { once: true });
    this.deadline = setTimeout(() => this.own.abort(timedOut()), asInt(options.limits.timeoutMs));
  }

  /** Le pide al servidor que deje de trabajar en esta lectura. No falla: quedan los plazos. */
  private kill(): Promise<void> {
    if (this.killed === undefined) {
      const { id } = this.session;
      const working = this.busy || this.cursorOpen;
      this.killed =
        id === undefined || !working
          ? Promise.resolve()
          : untilAborted(
              this.options.client.db("admin").command({ killSessions: [id] }),
              AbortSignal.timeout(CLOSE_TIMEOUT_MS),
            ).then(
              () => {},
              () => {},
            );
      this.options.onKill(this.killed);
    }
    return this.killed;
  }

  /** Espera algo del servidor. Con cualquier falla sale un error de la fuente. */
  private async ask<T>(work: () => Promise<T>): Promise<T> {
    this.signal.throwIfAborted();
    this.busy = true;
    try {
      return await untilAborted(work(), this.signal);
    } catch (error) {
      if (this.signal.aborted) throw this.signal.reason;
      throw toSourceError(error);
    } finally {
      if (!this.signal.aborted) this.busy = false;
    }
  }

  private timeLeft(): number {
    const left = this.options.limits.timeoutMs - (Date.now() - this.started);
    if (left <= 0) throw timedOut();
    return asInt(left);
  }

  /**
   * Qué clase de colección es. MongoDB contesta vacío al leer una que no existe: aquí es un error,
   * y a quien administra le dice cuáles hay.
   */
  async kindOfCollection(): Promise<string> {
    const { client, database, settings } = this.options;
    const list = (filter: Record<string, string>) =>
      this.ask(async () => {
        const answer = await client
          .db(database)
          .command(
            { listCollections: 1, nameOnly: true, authorizedCollections: true, filter },
            { session: this.session },
          );
        const found: unknown = answer.cursor?.firstBatch;
        return (Array.isArray(found) ? found : []) as { name?: unknown; type?: unknown }[];
      });
    const [found] = await list({ name: settings.collection });
    if (found !== undefined) return typeof found.type === "string" ? found.type : "collection";
    const names = (await list({}))
      .map((one) => String(one.name))
      .filter((name) => !name.startsWith("system."))
      .sort();
    const shown = names.slice(0, SHOWN_COLLECTIONS).map((name) => `"${name}"`);
    if (names.length > shown.length) shown.push("…");
    throw new SourceError("configuration", "The collection does not exist, or cannot be read", {
      sourceMessage: `no collection "${settings.collection}" that this credential can read; there is ${
        shown.length === 0 ? "none" : shown.join(", ")
      }`,
    });
  }

  /** Los documentos, de a grupos como los manda el servidor: a lo más `fetch` en cada pedido. */
  private async *groups(
    find: Pick<FindOptions, "sort" | "limit">,
    fetch: number = MAX_FETCH,
  ): AsyncGenerator<Uint8Array[]> {
    const { client, database, readFrom, settings } = this.options;
    const batchSize = asInt(Math.min(find.limit ?? MAX_INT32, fetch, MAX_FETCH));
    const cursor = client
      .db(database)
      .collection(settings.collection)
      .find(settings.filter, {
        ...find,
        session: this.session,
        raw: true,
        batchSize,
        maxTimeMS: this.timeLeft(),
        readPreference: readFrom === "secondary" ? "secondaryPreferred" : "primary",
      }) as unknown as FindCursor<Uint8Array>;
    this.cursorOpen = true;
    try {
      for (;;) {
        const first = await this.ask(() => cursor.next());
        if (first === null) return;
        yield [first, ...cursor.readBufferedDocuments()];
      }
    } finally {
      // Suelta el cursor del servidor. Al cortar lo suelta la sesión, que muere con lo que tenía.
      if (!this.signal.aborted) {
        await untilAborted(cursor.close(), AbortSignal.timeout(CLOSE_TIMEOUT_MS)).catch(() => {});
        this.cursorOpen = false;
      }
    }
  }

  /**
   * Las columnas, mirando documentos. No se pasa del tope de bytes de la lectura: con documentos
   * enormes decide con los que cupieron. Los pide de a muchos aunque quien lee quiera lotes chicos:
   * estos documentos no se entregan, y una vista previa haría un viaje al servidor cada pocos.
   */
  async plan(kind: string): Promise<ColumnPlan> {
    const { settings, limits, typeOverrides } = this.options;
    const planner = new ColumnPlanner(settings.flattenDepth, overridesOf(typeOverrides));
    const budget = limits.maxBytesRead ?? Number.POSITIVE_INFINITY;
    let looked = 0;
    const look = async (find: Pick<FindOptions, "sort" | "limit">): Promise<number> => {
      let count = 0;
      for await (const group of this.groups(find)) {
        for (const bytes of group) {
          planner.add(decodeDocument(bytes));
          count += 1;
          looked += bytes.byteLength;
          this.bytes += bytes.byteLength;
          if (looked >= budget) return count;
        }
      }
      return count;
    };
    if (settings.sample === 0) {
      await look({});
      return planner.finish();
    }
    // Una vista o una serie de tiempo no tienen índice de `_id`: ordenarlas costaría leerlas enteras.
    const bothEnds = kind === "collection" && settings.sample > 1;
    const head = bothEnds ? Math.ceil(settings.sample / 2) : settings.sample;
    const count = await look({ limit: asInt(head) });
    if (bothEnds && count === head && looked < budget) {
      // Los campos nuevos de una colección están en sus documentos más recientes.
      await look({ sort: { _id: -1 }, limit: asInt(settings.sample - head) });
    }
    return planner.finish();
  }

  /** Las filas, por lotes. */
  async *batches(plan: ColumnPlan): AsyncGenerator<Row[]> {
    const { settings, limits } = this.options;
    const maxRows = Math.max(1, Math.floor(limits.maxRows));
    const maxBatch = Math.max(1, Math.floor(limits.maxBatchRows));
    const budget = limits.maxBytesRead;
    let delivered = 0;
    let read = 0;
    let rows: Row[] = [];
    let weight = 0;
    const all = maxRows <= MAX_INT32 ? { limit: maxRows } : {};
    for await (const group of this.groups(all, maxBatch)) {
      for (const bytes of group) {
        read += bytes.byteLength;
        this.bytes += bytes.byteLength;
        if (budget !== undefined && read > budget) {
          throw new SourceError("limit_exceeded", "The read went over the limit of bytes", {
            sourceMessage: `the read went over ${budget} bytes`,
          });
        }
        const document: PlainDocument = decodeDocument(bytes);
        rows.push(encodeDocument(document, plan, settings.newFields));
        weight += bytes.byteLength;
        delivered += 1;
        if (rows.length >= maxBatch || weight >= MAX_BATCH_BYTES || delivered >= maxRows) {
          yield rows;
          rows = [];
          weight = 0;
          if (delivered >= maxRows) return;
        }
      }
    }
    if (rows.length > 0) yield rows;
  }

  /** Corta lo que quede en curso y suelta la sesión. */
  async close(): Promise<void> {
    clearTimeout(this.deadline);
    if (this.busy || this.cursorOpen) {
      this.own.abort(new SourceError("unavailable", "The read was closed"));
      await this.kill();
    }
    this.signal.removeEventListener("abort", this.onAbort);
    await untilAborted(this.session.endSession(), AbortSignal.timeout(CLOSE_TIMEOUT_MS)).catch(
      () => {},
    );
    this.options.onClose();
  }
}

/** Abre la lectura de una colección. */
export async function readCollection(options: ReadOptions): Promise<ResultCursor> {
  const reading = new Reading(options);
  let plan: ColumnPlan;
  try {
    plan = await reading.plan(await reading.kindOfCollection());
  } catch (error) {
    // Si se canceló, quien llama no espera a que el servidor confirme el corte.
    const closed = reading.close();
    if (!options.signal.aborted) await closed;
    throw error;
  }
  const inner = cursorFromBatches(plan.columns, reading.batches(plan), {
    stats: () => ({ bytesRead: reading.bytes }),
  });
  let closed: Promise<void> | undefined;
  return {
    columns: inner.columns,
    next: () => inner.next(),
    stats: () => inner.stats(),
    close() {
      closed ??= (async () => {
        // Cortar primero: cerrar los lotes espera al llamado que esté pendiente.
        await reading.close();
        await inner.close();
      })();
      return closed;
    },
  };
}

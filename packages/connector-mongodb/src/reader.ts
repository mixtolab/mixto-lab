/**
 * Reading a collection: looking at documents to decide the columns, and then delivering it in
 * batches.
 *
 * - Everything of a read runs in one same server session. Cancelling kills it (`killSessions`): the
 *   server stops working at that moment, and an account can always kill its own. Cutting only the
 *   connection is not enough: the server goes on until it tries to answer.
 * - The read deadline cuts here even if the server does not answer, and it also receives it, in case
 *   the cut does not reach it.
 * - Nothing of what is read stays in memory beyond the batch being built.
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

/** The most gathered in a batch, measured in what its documents weigh in the source. */
const MAX_BATCH_BYTES = 8 * 1024 * 1024;
/** Documents per request to the server, which also cuts each response at 16 MB. */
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
  /** Called once, when the read released everything. */
  readonly onClose: () => void;
  /** Receives each cut asked of the server: the connection is not closed before it goes out. */
  readonly onKill: (kill: Promise<void>) => void;
}

function timedOut(): SourceError {
  return new SourceError("timeout", "The source took too long");
}

/** The names shown to whoever got the collection wrong. */
const SHOWN_COLLECTIONS = 30;

/** A read in progress: its session on the server, its cut and what it has read. */
class Reading {
  bytes = 0;
  private readonly session: ClientSession;
  private readonly own = new AbortController();
  private readonly signal: AbortSignal;
  private killed: Promise<void> | undefined;
  /** There is an unanswered request, or an open cursor on the server. */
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

  /** Asks the server to stop working on this read. It does not fail: the deadlines remain. */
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

  /** Waits for something from the server. With any failure a source error comes out. */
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
   * What kind of collection it is. MongoDB answers empty on reading one that does not exist: here
   * it is an error, and whoever administers is told which ones there are.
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

  /** The documents, in groups as the server sends them: at most `fetch` in each request. */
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
      // Releases the server cursor. On cutting, the session releases it, which dies with what it
      // had.
      if (!this.signal.aborted) {
        await untilAborted(cursor.close(), AbortSignal.timeout(CLOSE_TIMEOUT_MS)).catch(() => {});
        this.cursorOpen = false;
      }
    }
  }

  /**
   * The columns, looking at documents. It does not go over the read byte cap: with huge documents
   * it decides with those that fit. It requests them many at a time even if the reader wants small
   * batches: these documents are not delivered, and a preview would make a trip to the server every
   * few.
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
    // A view or a time series has no `_id` index: sorting them would cost reading them whole.
    const bothEnds = kind === "collection" && settings.sample > 1;
    const head = bothEnds ? Math.ceil(settings.sample / 2) : settings.sample;
    const count = await look({ limit: asInt(head) });
    if (bothEnds && count === head && looked < budget) {
      // The new fields of a collection are in its most recent documents.
      await look({ sort: { _id: -1 }, limit: asInt(settings.sample - head) });
    }
    return planner.finish();
  }

  /** The rows, in batches. */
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

  /** Cuts whatever is left in progress and releases the session. */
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

/** Opens the read of a collection. */
export async function readCollection(options: ReadOptions): Promise<ResultCursor> {
  const reading = new Reading(options);
  let plan: ColumnPlan;
  try {
    plan = await reading.plan(await reading.kindOfCollection());
  } catch (error) {
    // If it was cancelled, the caller does not wait for the server to confirm the cut.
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
        // Cut first: closing the batches waits for the call that is pending.
        await reading.close();
        await inner.close();
      })();
      return closed;
    },
  };
}

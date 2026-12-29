/**
 * The rows of a query as they arrive, with a brake: the driver pushes them, and when too many pile
 * up without anyone asking for them it is asked to wait.
 */
import type { Request } from "@mixto/source-kit/tds";
import type { ResultField } from "./values";

/** With how many unrequested rows it brakes, and with how many it is released again. */
const HIGH_WATER = 2000;
const LOW_WATER = 500;

export class RowFeed {
  private readonly rows: unknown[][] = [];
  private columns: readonly ResultField[] | undefined;
  private failure: unknown;
  private discarding = false;
  private paused = false;
  private results = 0;
  private readonly waiters: (() => void)[] = [];
  /** The server finished answering: no more rows arrive. */
  done = false;

  /** What to do if the query delivers a second result. */
  onSecondResult = (): void => {};

  private request: Request | undefined;

  watch(request: Request): void {
    this.request = request;
    request.on("columnMetadata", (columns) => {
      this.results += 1;
      if (this.results > 1) {
        this.onSecondResult();
        return;
      }
      this.columns = Object.values(columns);
      this.wake();
    });
    request.on("row", (columns: readonly { value: unknown }[]) => {
      if (this.discarding || this.results > 1) return;
      this.rows.push(columns.map((column) => column.value));
      if (!this.paused && this.rows.length >= HIGH_WATER) {
        this.paused = true;
        request.pause();
      }
      this.wake();
    });
  }

  /** The query finished, well or badly. */
  complete(error: unknown): void {
    this.done = true;
    if (error) this.fail(error);
    this.wake();
  }

  /** Something went wrong: the first reason is the one that counts. */
  fail(error: unknown): void {
    this.failure ??= error;
    this.wake();
  }

  /** Lets what is left run without keeping anything. */
  discard(): void {
    this.discarding = true;
    this.rows.length = 0;
    this.release();
  }

  private release(): void {
    if (!this.paused) return;
    this.paused = false;
    this.request?.resume();
  }

  private wake(): void {
    for (const resolve of this.waiters.splice(0)) resolve();
  }

  private changed(): Promise<void> {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  /** The result columns. `undefined` if the query finished without delivering any. */
  async fields(): Promise<readonly ResultField[] | undefined> {
    while (this.columns === undefined && this.failure === undefined && !this.done) {
      await this.changed();
    }
    if (this.failure !== undefined) throw this.failure;
    return this.columns;
  }

  /** The next row, or `undefined` if there are no more. */
  async next(): Promise<unknown[] | undefined> {
    while (this.rows.length === 0 && this.failure === undefined && !this.done) {
      this.release();
      await this.changed();
    }
    // An error cuts the result even if rows are left: it is not delivered halfway as if nothing.
    if (this.failure !== undefined) throw this.failure;
    const row = this.rows.shift();
    if (this.rows.length <= LOW_WATER) this.release();
    return row;
  }

  /** Waits for the server to finish answering. */
  async settled(): Promise<void> {
    while (!this.done) await this.changed();
  }
}

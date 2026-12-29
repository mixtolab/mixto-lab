/**
 * The rows of a query, one at a time, with a brake: if the reader goes slower than the source, the
 * socket stops being read and the source waits. The library has no server cursors.
 */
import type { Connection } from "mysql2";
import type { ResultField } from "./values";

/** What the library emits while a prepared statement runs. */
export interface RunningStatement {
  on(event: "fields", listener: (fields: readonly ResultField[]) => void): void;
  on(event: "result", listener: (row: unknown) => void): void;
  on(event: "end", listener: () => void): void;
  on(event: "error", listener: (error: unknown) => void): void;
}

/** How many rows are kept undelivered before braking. */
const HIGH_WATER = 1000;

export class RowFeed {
  #queue: unknown[][] = [];
  #head = 0;
  #fields: readonly ResultField[] | undefined;
  #ended = false;
  #failure: { readonly error: unknown } | undefined;
  #paused = false;
  #discarding = false;
  #wake: (() => void)[] = [];
  readonly #connection: Connection;

  constructor(statement: RunningStatement, connection: Connection) {
    this.#connection = connection;
    statement.on("fields", (fields) => {
      this.#fields ??= fields;
      this.#notify();
    });
    statement.on("result", (row) => {
      if (this.#discarding || !Array.isArray(row)) return;
      this.#queue.push(row);
      if (!this.#paused && this.#queue.length - this.#head >= HIGH_WATER) {
        this.#paused = true;
        connection.pause();
      }
      this.#notify();
    });
    statement.on("end", () => {
      this.#ended = true;
      this.#notify();
    });
    // It is always listened to: an error notice with no one to hear it brings down the process.
    statement.on("error", (error) => this.fail(error));
  }

  /** Did the statement finish on the server, well or badly? */
  get done(): boolean {
    return this.#ended || this.#failure !== undefined;
  }

  fail(error: unknown): void {
    if (this.done) return;
    this.#failure = { error };
    this.#notify();
  }

  resume(): void {
    if (!this.#paused) return;
    this.#paused = false;
    this.#connection.resume();
  }

  /** Stops keeping rows and reads what is left, so that the connection is useful again. */
  discard(): void {
    this.#discarding = true;
    this.#queue = [];
    this.#head = 0;
    this.resume();
  }

  /** Waits for the statement to finish, well or badly. */
  async settled(): Promise<void> {
    while (!this.done) await this.#changed();
  }

  /** The result columns, or `undefined` if the statement finished without a result. */
  async fields(): Promise<readonly ResultField[] | undefined> {
    while (this.#fields === undefined && !this.done) await this.#changed();
    if (this.#fields === undefined && this.#failure) throw this.#failure.error;
    return this.#fields;
  }

  /** The next row, or `undefined` at the end. */
  async next(): Promise<unknown[] | undefined> {
    for (;;) {
      const row = this.#queue[this.#head];
      if (row !== undefined) {
        this.#head += 1;
        if (this.#head >= HIGH_WATER) {
          this.#queue = this.#queue.slice(this.#head);
          this.#head = 0;
        }
        if (this.#queue.length - this.#head < HIGH_WATER / 2) this.resume();
        return row;
      }
      if (this.#failure) throw this.#failure.error;
      if (this.#ended) return undefined;
      this.resume();
      await this.#changed();
    }
  }

  #changed(): Promise<void> {
    return new Promise((resolve) => this.#wake.push(resolve));
  }

  #notify(): void {
    const waiting = this.#wake;
    this.#wake = [];
    for (const wake of waiting) wake();
  }
}

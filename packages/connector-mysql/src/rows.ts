/**
 * Las filas de una consulta, de a una, con freno: si quien lee va más lento que la fuente, se deja
 * de leer del socket y la fuente espera. La librería no tiene cursores en el servidor.
 */
import type { Connection } from "mysql2";
import type { ResultField } from "./values";

/** Lo que la librería emite mientras corre una sentencia preparada. */
export interface RunningStatement {
  on(event: "fields", listener: (fields: readonly ResultField[]) => void): void;
  on(event: "result", listener: (row: unknown) => void): void;
  on(event: "end", listener: () => void): void;
  on(event: "error", listener: (error: unknown) => void): void;
}

/** Cuántas filas se guardan sin entregar antes de frenar. */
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
    // Se escucha siempre: un aviso de error sin nadie que lo oiga tumba el proceso.
    statement.on("error", (error) => this.fail(error));
  }

  /** ¿Terminó la sentencia en el servidor, bien o mal? */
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

  /** Deja de guardar filas y lee lo que quede, para que la conexión vuelva a servir. */
  discard(): void {
    this.#discarding = true;
    this.#queue = [];
    this.#head = 0;
    this.resume();
  }

  /** Espera a que la sentencia termine, bien o mal. */
  async settled(): Promise<void> {
    while (!this.done) await this.#changed();
  }

  /** Las columnas del resultado, o `undefined` si la sentencia terminó sin resultado. */
  async fields(): Promise<readonly ResultField[] | undefined> {
    while (this.#fields === undefined && !this.done) await this.#changed();
    if (this.#fields === undefined && this.#failure) throw this.#failure.error;
    return this.#fields;
  }

  /** La fila siguiente, o `undefined` al final. */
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

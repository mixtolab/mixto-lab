/**
 * Las filas de una consulta a medida que llegan, con freno: el controlador las empuja, y cuando se
 * juntan demasiadas sin que nadie las pida se le pide que espere.
 */
import type { Request } from "@mixto/source-kit/tds";
import type { ResultField } from "./values";

/** Con cuántas filas sin pedir se frena, y con cuántas se vuelve a soltar. */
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
  /** El servidor terminó de contestar: ya no llegan más filas. */
  done = false;

  /** Qué hacer si la consulta entrega un segundo resultado. */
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

  /** La consulta terminó, bien o mal. */
  complete(error: unknown): void {
    this.done = true;
    if (error) this.fail(error);
    this.wake();
  }

  /** Algo salió mal: el primer motivo es el que vale. */
  fail(error: unknown): void {
    this.failure ??= error;
    this.wake();
  }

  /** Deja correr lo que falta sin guardar nada. */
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

  /** Las columnas del resultado. `undefined` si la consulta terminó sin entregar ninguno. */
  async fields(): Promise<readonly ResultField[] | undefined> {
    while (this.columns === undefined && this.failure === undefined && !this.done) {
      await this.changed();
    }
    if (this.failure !== undefined) throw this.failure;
    return this.columns;
  }

  /** La fila siguiente, o `undefined` si no hay más. */
  async next(): Promise<unknown[] | undefined> {
    while (this.rows.length === 0 && this.failure === undefined && !this.done) {
      this.release();
      await this.changed();
    }
    // Un error corta el resultado aunque queden filas: no se entrega a medias como si nada.
    if (this.failure !== undefined) throw this.failure;
    const row = this.rows.shift();
    if (this.rows.length <= LOW_WATER) this.release();
    return row;
  }

  /** Espera a que el servidor termine de contestar. */
  async settled(): Promise<void> {
    while (!this.done) await this.changed();
  }
}

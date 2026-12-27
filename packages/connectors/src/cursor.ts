/**
 * Arma un resultado por lotes a partir de algo que se puede recorrer. Es la forma corta de
 * cumplir `ResultCursor` desde un conector: una función generadora entrega los lotes y su
 * `finally` suelta lo que tenga tomado.
 */
import type { ResultCursor, SourceStats } from "./connector";
import type { ColumnInfo, Row } from "./values";

type Batches = Iterable<readonly Row[]> | AsyncIterable<readonly Row[]>;

export interface CursorOptions {
  /** Lo que la fuente informó hasta el momento. */
  readonly stats?: () => SourceStats;
  /** Se llama una sola vez, al cerrar. */
  readonly onClose?: () => void | Promise<void>;
}

function iteratorOf(batches: Batches): Iterator<readonly Row[]> | AsyncIterator<readonly Row[]> {
  return Symbol.asyncIterator in batches
    ? batches[Symbol.asyncIterator]()
    : batches[Symbol.iterator]();
}

export function cursorFromBatches(
  columns: readonly ColumnInfo[],
  batches: Batches,
  options: CursorOptions = {},
): ResultCursor {
  const iterator = iteratorOf(batches);
  let finished = false;
  let closed = false;

  return {
    columns,

    async next() {
      while (!finished && !closed) {
        const step = await iterator.next();
        if (step.done === true) {
          finished = true;
          break;
        }
        // Un lote vacío no dice nada: se pide el siguiente.
        if (step.value.length > 0) return step.value;
      }
      return null;
    },

    stats() {
      return options.stats?.() ?? {};
    },

    async close() {
      if (closed) return;
      closed = true;
      try {
        // Avisa a quien entrega los lotes que ya no se va a leer más.
        if (!finished) await iterator.return?.();
      } finally {
        await options.onClose?.();
      }
    },
  };
}

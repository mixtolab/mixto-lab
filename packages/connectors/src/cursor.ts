/**
 * Builds a result in batches from something that can be walked. It is the short way to meet
 * `ResultCursor` from a connector: a generator function delivers the batches and its `finally`
 * releases what it has taken.
 */
import type { ResultCursor, SourceStats } from "./connector";
import type { ColumnInfo, Row } from "./values";

type Batches = Iterable<readonly Row[]> | AsyncIterable<readonly Row[]>;

export interface CursorOptions {
  /** What the source reported so far. */
  readonly stats?: () => SourceStats;
  /** It is called only once, on closing. */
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
        // An empty batch says nothing: the next one is requested.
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
        // Tells whoever delivers the batches that no more will be read.
        if (!finished) await iterator.return?.();
      } finally {
        await options.onClose?.();
      }
    },
  };
}

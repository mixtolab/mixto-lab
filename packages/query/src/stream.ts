/**
 * Leer un resultado entero por lotes y pasárselo a quien lo guarda, sin juntarlo en memoria: el
 * refresco de un dataset guardado (F4 tarea 3, ADR 0269).
 *
 * Habla con la fuente igual que `executeQuery`: estima antes si el conector sabe, pide confirmar
 * una lectura grande, hace cumplir el tiempo y los bytes aunque el conector no los respete, y
 * comprueba cada valor. Cambia en dos cosas:
 * - No trunca. Un resultado a medias guardado como si fuera entero daría otra cifra, así que
 *   pasarse de filas es un error.
 * - No aplica ninguna decisión de acceso y por eso **no devuelve filas**: se las entrega solo a
 *   `consume`, y lo que devuelve son cuentas. Quien llama guarda lo que lee y aplica el acceso de
 *   cada persona al leer lo guardado.
 *
 * El tiempo es uno solo para estimar, ejecutar, leer y guardar: `consume` recibe la señal y deja
 * de escribir cuando se activa.
 */
import type {
  Capability,
  ColumnInfo,
  ConnectorSession,
  ResultCursor,
  Row,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import type { CompiledQuery } from "./compile";
import {
  BATCH_ROWS,
  CLOSE_GRACE_MS,
  cancelledError,
  closeWithin,
  limitError,
  passReadConfirmation,
  type QueryLimits,
  type ReadConfirmation,
} from "./execute";
import {
  assertParams,
  checkColumns,
  checkRow,
  invalidResult,
  reported,
  untilAborted,
} from "./source-reading";

export interface StreamOptions {
  /** La sesión abierta. Quien llama la cierra. */
  readonly session: ConnectorSession;
  /** Lo que el manifiesto del conector declara. */
  readonly capabilities: readonly Capability[];
  readonly query: CompiledQuery;
  /** Los límites. El tamaño lo mide quien guarda, que sabe cuánto ocupa de verdad. */
  readonly limits: Omit<QueryLimits, "maxResultBytes">;
  /** El umbral de aviso de la conexión y lo que quien pide aceptó (ADR 0090). */
  readonly readConfirmation?: ReadConfirmation | undefined;
  /** Se activa cuando quien pidió deja de esperar. */
  readonly signal?: AbortSignal | undefined;
  /** Lo que ya se usó del tiempo antes de llamar, en milisegundos. */
  readonly elapsedMs?: number | undefined;
  /** El reloj, en milisegundos. Para las pruebas. */
  readonly now?: (() => number) | undefined;
}

/** Lo que recibe quien guarda. */
export interface ResultStream {
  readonly columns: readonly ColumnInfo[];
  /** Las filas, ya comprobadas, en el orden de la fuente. Se recorre una sola vez. */
  readonly batches: AsyncIterable<readonly Row[]>;
  /** Se activa al cumplirse el tiempo o cuando quien pidió deja de esperar. */
  readonly signal: AbortSignal;
}

export interface StreamStats {
  readonly rows: number;
  /** Lo que la fuente dijo que leyó, si lo dijo. */
  readonly bytesRead: number | null;
  readonly estimatedBytesRead: number | null;
}

/** El resultado tiene más filas que las que se dejan guardar. */
export function tooManyRowsError(maxRows: number): AppError {
  return new AppError("validation_failed", "The result has more rows than allowed", {
    details: { reason: "too_many_rows", maxRows },
  });
}

/**
 * Estima, ejecuta y le pasa el resultado a `consume`. Devuelve lo que devolvió `consume` y las
 * cuentas de la lectura. Si `consume` termina, la ejecución terminó bien aunque el tiempo se
 * cumpla en ese instante: lo guardado ya está guardado.
 */
export async function streamQuery<T>(
  options: StreamOptions,
  consume: (stream: ResultStream) => Promise<T>,
): Promise<{ readonly value: T; readonly stats: StreamStats }> {
  const { session, limits, query } = options;
  const now = options.now ?? (() => performance.now());
  const started = now();
  assertParams(query.params);
  const execute = session.execute;
  if (execute === undefined) {
    throw new AppError("validation_failed", "This connection does not run queries", {
      details: { reason: "not_a_query_source" },
    });
  }

  const budget = limits.timeoutMs - (reported(options.elapsedMs) ?? 0);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), Math.max(0, budget));
  if (budget <= 0) deadline.abort();
  const caller = options.signal;
  const signal =
    caller === undefined ? deadline.signal : AbortSignal.any([caller, deadline.signal]);
  const call = { signal };
  let cursor: ResultCursor | undefined;
  let opening: Promise<ResultCursor> | undefined;
  let estimatedBytesRead: number | null = null;
  let rows = 0;

  try {
    signal.throwIfAborted();
    if (options.capabilities.includes("estimate") && session.estimate !== undefined) {
      const estimate = await untilAborted(
        session.estimate.call(session, { sql: query.sql, params: query.params }, call),
        signal,
      );
      estimatedBytesRead = reported(estimate.bytesRead);
      if (estimatedBytesRead !== null && estimatedBytesRead > limits.maxBytesRead) {
        throw limitError("limit_exceeded", "bytes_read", limits.maxBytesRead);
      }
      passReadConfirmation(options.readConfirmation, estimatedBytesRead, false);
    }

    // Una fila de más, para saber que se pasó: un conector que corta en el tope no lo dice.
    const sourceRows = limits.maxRows + 1;
    opening = execute.call(
      session,
      {
        sql: query.sql,
        params: query.params,
        limits: {
          maxRows: sourceRows,
          maxBatchRows: Math.min(BATCH_ROWS, sourceRows),
          timeoutMs: Math.max(1, Math.ceil(budget - (now() - started))),
          maxBytesRead: limits.maxBytesRead,
        },
      },
      call,
    );
    const reading = await untilAborted(opening, signal);
    cursor = reading;
    const types = checkColumns(reading.columns);

    let finished = false;
    const batches = (async function* (): AsyncGenerator<readonly Row[]> {
      for (;;) {
        const batch: unknown = await untilAborted(reading.next(), signal);
        if (batch === null) break;
        if (!Array.isArray(batch)) throw invalidResult("batch");
        const checked = batch.map((row: unknown) => checkRow(row, types));
        rows += checked.length;
        if (rows > limits.maxRows) throw tooManyRowsError(limits.maxRows);
        const read = reported(reading.stats().bytesRead);
        if (read !== null && read > limits.maxBytesRead) {
          throw limitError("limit_exceeded", "bytes_read", limits.maxBytesRead);
        }
        signal.throwIfAborted();
        if (checked.length > 0) yield checked;
      }
      finished = true;
    })();
    const value = await consume({ columns: reading.columns, batches, signal });
    // Guardar solo una parte y darla por entera sería otra cifra.
    if (!finished) {
      throw new AppError("internal", "The result was not read to its end", {
        details: { reason: "partial_read" },
      });
    }
    return {
      value,
      stats: { rows, bytesRead: reported(reading.stats().bytesRead), estimatedBytesRead },
    };
  } catch (error) {
    if (deadline.signal.aborted) throw limitError("timeout", "time", limits.timeoutMs);
    if (caller?.aborted) throw cancelledError();
    throw error;
  } finally {
    clearTimeout(timer);
    if (cursor !== undefined) await closeWithin(cursor, CLOSE_GRACE_MS);
    else opening?.then((late) => void closeWithin(late, CLOSE_GRACE_MS)).catch(() => {});
  }
}

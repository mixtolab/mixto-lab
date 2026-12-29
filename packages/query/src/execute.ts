/**
 * Ejecutar con límites y normalizar: los pasos del motor que hablan con la fuente. Recibe una
 * sesión ya abierta y una consulta ya armada; abrir y cerrar la sesión, autorizar y anotar en
 * el historial es de quien llama (la app).
 *
 * Los límites los hace cumplir el motor contando, aunque el conector no los respete:
 * - Filas: se piden las del límite y una más. Si llega la de más, el resultado se corta ahí y
 *   queda marcado como truncado.
 * - Tamaño del resultado: se cuenta cada fila como irá en la respuesta. La que no cabe corta el
 *   resultado, que queda truncado. Este límite no viaja al conector.
 * - Bytes leídos: si el conector sabe estimar, se pregunta antes y no se ejecuta lo que se
 *   pasa. Durante la lectura se mira lo que informa la fuente después de cada lote.
 * - Tiempo: uno solo para estimar, ejecutar y leer. Al cumplirse se cancela el llamado y se
 *   deja de esperar al conector, responda o no.
 * Pasarse de bytes o de tiempo es un error de la fuente (`limit_exceeded`, `timeout`) que dice
 * qué límite fue y cuánto era. Truncar no es un error: el resultado lo informa.
 *
 * Normalizar: el conector entrega cada valor en la forma única de su tipo común. Aquí se
 * comprueba, fila por fila: un valor que no la tiene es una falla del conector.
 *
 * Acceso a datos (ADR 0032): si quien llama entrega la decisión de acceso de quien pide, cada
 * fila pasa por la puerta (`access.ts`) apenas se lee y antes de contarla. Lo que este archivo
 * devuelve ya está filtrado: no existe un resultado intermedio con filas o valores de más.
 */
import {
  type Capability,
  type ConnectorSession,
  type ResultCursor,
  type Row,
  type SourceErrorClass,
  sourceErrorClass,
} from "@mixto/connectors";
import { type AccessDecision, AppError } from "@mixto/core";
import { type AccessGate, openAccessGate, type ResultColumn } from "./access";
import type { CompiledQuery } from "./compile";
import type { RowPrefilter } from "./pushdown";
import {
  assertParams,
  checkColumns,
  checkRow,
  invalidResult,
  reported,
  untilAborted,
} from "./source-reading";

// ── Límites ────────────────────────────────────────────────────────────────────────────

/** Los cuatro límites de una ejecución. */
export interface QueryLimits {
  /** Filas que se devuelven, como máximo. */
  readonly maxRows: number;
  /** Tiempo para estimar, ejecutar y leer, en milisegundos. */
  readonly timeoutMs: number;
  /** Tamaño del resultado como va en la respuesta, en bytes. */
  readonly maxResultBytes: number;
  /** Bytes que la fuente puede leer. */
  readonly maxBytesRead: number;
}

export const LIMIT_KEYS = ["maxRows", "timeoutMs", "maxResultBytes", "maxBytesRead"] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

/** Lo que alguien pide bajar de los límites: cualquiera de los cuatro, o ninguno. */
export type LowerLimits = { readonly [K in LimitKey]?: number | undefined };

const isLimit = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

/**
 * Los límites de una ejecución: el techo de la instalación, bajado por lo que pidan la conexión,
 * el conjunto de datos o la petición. Lo que pide subir queda en el techo: nunca se sube.
 * Un valor que no es un entero desde 1 se rechaza.
 */
export function narrowLimits(
  ceiling: QueryLimits,
  ...lower: readonly (LowerLimits | null | undefined)[]
): QueryLimits {
  for (const key of LIMIT_KEYS) {
    if (!isLimit(ceiling[key])) {
      throw new AppError("internal", "The installation limits are not valid");
    }
  }
  const out: Record<LimitKey, number> = { ...ceiling };
  for (const limits of lower) {
    if (limits === null || limits === undefined) continue;
    for (const key of LIMIT_KEYS) {
      const value = limits[key];
      if (value === undefined) continue;
      if (!isLimit(value)) {
        throw new AppError("validation_failed", "A limit must be a whole number from 1", {
          details: { reason: "invalid_limits", limit: key },
        });
      }
      out[key] = Math.min(out[key], value);
    }
  }
  return out;
}

// ── Lo que devuelve ────────────────────────────────────────────────────────────────────

/** Por qué se cortó un resultado. */
export type TruncatedBy = "rows" | "result_size";

export interface QueryStats {
  /** Filas devueltas. */
  readonly rows: number;
  /** Tamaño de las columnas y las filas devueltas, como van en la respuesta. */
  readonly resultBytes: number;
  /** Lo que la fuente dijo que leyó, si lo dijo. */
  readonly bytesRead: number | null;
  /** Lo que el conector estimó antes de ejecutar, si sabe estimar. */
  readonly estimatedBytesRead: number | null;
  readonly durationMs: number;
}

export interface QueryResult {
  /** Las columnas que se entregan. Con una política, sin las ocultas y con las vacías marcadas. */
  readonly columns: readonly ResultColumn[];
  readonly rows: readonly Row[];
  readonly truncated: boolean;
  readonly truncatedBy: TruncatedBy | null;
  readonly stats: QueryStats;
}

// ── Errores ────────────────────────────────────────────────────────────────────────────

/** Qué límite cortó una ejecución con error. */
export type LimitError = "bytes_read" | "time";

/**
 * Un límite del motor que se pasó: un error de la fuente con su clase, más qué límite fue y
 * cuánto era. No trae mensaje de la fuente.
 */
export function limitError(errorClass: SourceErrorClass, limit: LimitError, max: number): AppError {
  const message =
    limit === "time"
      ? "The query did not finish within the time limit"
      : "The query reads more than the limit allows";
  return new AppError("source_error", message, { details: { errorClass, limit, max } });
}

/** La ejecución se canceló porque quien la pidió ya no espera. */
export function cancelledError(): AppError {
  return new AppError("conflict", "The query was cancelled", { details: { reason: "cancelled" } });
}

// ── Lo que la fuente lee y la persona no recibe ────────────────────────────────────────

/**
 * ¿Recibe quien pide menos filas de las que lee la fuente? Sí cuando su decisión de acceso le
 * filtra filas (`filtered`) y también cuando no le deja ninguna (`none`): en los dos casos la
 * fuente estima y lee antes de esa decisión. Entonces ningún número que cuente lo que la fuente
 * lee (bytes estimados, bytes leídos) se le entrega, ni se compara con un tope que ella pueda
 * mover: diría cuánto hay de lo que no ve (ADR 0090, revisión).
 */
export function rowsHeldBack(access: AccessDecision | null): boolean {
  return access !== null && access.rows.kind !== "all";
}

// ── Confirmar una lectura grande ───────────────────────────────────────────────────────

/**
 * El umbral de aviso de una conexión (ADR 0090): desde cuántos bytes estimados hay que confirmar
 * antes de ejecutar, y lo que quien pide ya aceptó. No es un límite: con la confirmación, la
 * consulta corre. Vale solo en una fuente que estima; una que no sabe estimar ejecuta directo.
 */
export interface ReadConfirmation {
  /** Desde cuántos bytes leídos estimados se pide confirmar. */
  readonly thresholdBytes: number;
  /**
   * Lo que aceptó quien pide: los bytes que vio en el rechazo, o `null` si aceptó sin número
   * (la fuente no los informó, o no se le entregan). Sin esto, no confirmó nada.
   */
  readonly accepted?: { readonly bytesRead: number | null } | undefined;
  /**
   * No hay nadie que confirme (el precalentado): corre igual, y quien llama lo deja anotado
   * (`onPassed`).
   */
  readonly unattended?: boolean | undefined;
  /** Lo estimado llegó al umbral y la consulta sigue: confirmada, o sin nadie que confirme. */
  readonly onPassed?: ((passed: ReadConfirmationPassed) => void) | undefined;
}

export interface ReadConfirmationPassed {
  readonly outcome: "confirmed" | "unattended";
  /** Lo que estimó la fuente, o `null` si no informó bytes. */
  readonly estimatedBytesRead: number | null;
}

/** Falta confirmar la lectura: nada se ejecutó. Lleva el umbral y, si se entrega, lo estimado. */
export function readConfirmationError(
  thresholdBytes: number,
  estimatedBytesRead: number | null,
  withheld: boolean,
): AppError {
  return new AppError("conflict", "The query reads enough to need a confirmation", {
    details: {
      reason: "read_confirmation_required",
      confirmReadBytes: thresholdBytes,
      estimatedBytesRead: withheld ? null : estimatedBytesRead,
      withheld,
    },
  });
}

/**
 * Decide, con lo que la fuente acaba de estimar, si la consulta puede seguir. Va justo después de
 * estimar y antes de ejecutar o de lanzar un trabajo, en el único camino que va a la fuente: así
 * no depende de que quien llama haya estimado antes ni de lo que su pantalla sabía.
 *
 * - Bajo el umbral: sigue.
 * - En el umbral o encima, o sin bytes informados (no se puede saber): sigue solo si quien pide
 *   aceptó eso mismo. Aceptar un número cubre hasta ese número: si la estimación creció (otra
 *   versión publicada, otros valores, la fuente cambió), se vuelve a pedir. Aceptar sin número
 *   cubre solo el caso en que no hay número que mostrar.
 * - `withheld`: quien pide no recibe todas las filas (`rowsHeldBack`) y el número no se le
 *   entrega (es de antes de su filtro). Entonces acepta sin número, y eso lo cubre.
 */
export function passReadConfirmation(
  confirmation: ReadConfirmation | undefined,
  estimatedBytesRead: number | null,
  withheld: boolean,
): void {
  if (confirmation === undefined) return;
  const { thresholdBytes, accepted } = confirmation;
  if (estimatedBytesRead !== null && estimatedBytesRead < thresholdBytes) return;
  if (confirmation.unattended === true) {
    confirmation.onPassed?.({ outcome: "unattended", estimatedBytesRead });
    return;
  }
  const covered =
    accepted !== undefined &&
    (withheld || estimatedBytesRead === null
      ? accepted.bytesRead === null
      : accepted.bytesRead !== null && estimatedBytesRead <= accepted.bytesRead);
  if (!covered) throw readConfirmationError(thresholdBytes, estimatedBytesRead, withheld);
  confirmation.onPassed?.({ outcome: "confirmed", estimatedBytesRead });
}

// ── Ejecutar ───────────────────────────────────────────────────────────────────────────

/** Filas por lote que se le piden al conector. */
export const BATCH_ROWS = 1000;

export interface ExecuteOptions {
  /** La sesión abierta. Quien llama la cierra. */
  readonly session: ConnectorSession;
  /** Lo que el manifiesto del conector declara. */
  readonly capabilities: readonly Capability[];
  readonly query: CompiledQuery;
  readonly limits: QueryLimits;
  /**
   * La decisión de acceso de quien pide sobre este resultado (`decideAccess` de `@mixto/core`).
   * Con `null` el resultado sale entero: es una consulta sin política. Quien llama decide
   * cuándo corresponde; este archivo solo la aplica, y la aplica siempre que venga.
   *
   * Es obligatoria a propósito: quien ejecuta tiene que decir qué decisión aplica, también
   * cuando es ninguna. Olvidarla no compila.
   */
  readonly access: AccessDecision | null;
  /**
   * La decisión que ya va escrita en el texto de la consulta (`compilePushdown`, ADR 0226): las
   * filas llegan filtradas y aquí no se vuelve a aplicar. Cuenta igual para lo que se le entrega
   * de la estimación a quien no ve todas las filas.
   */
  readonly appliedAccess?: AccessDecision | null | undefined;
  /**
   * Las políticas de fila puestas en la fuente antes de leer (`rowPrefilter`). Solo ahorra filas:
   * `access` se aplica igual. La estimación y el aviso de lectura grande se hacen sobre `query`,
   * como sin filtro.
   */
  readonly prefilter?: RowPrefilter | null | undefined;
  /**
   * El umbral de aviso de la conexión y lo que quien pide aceptó (ADR 0090). Sin esto, la
   * conexión no pide confirmar. Se mira con la estimación de este mismo llamado, antes de ejecutar.
   */
  readonly readConfirmation?: ReadConfirmation | undefined;
  /** Se activa cuando quien pidió deja de esperar. */
  readonly signal?: AbortSignal | undefined;
  /**
   * Lo que ya se usó del tiempo antes de llamar, en milisegundos (abrir la sesión, con
   * `withinTime`). Se descuenta del límite; el error sigue informando el límite entero.
   */
  readonly elapsedMs?: number | undefined;
  /** El reloj, en milisegundos. Para las pruebas. */
  readonly now?: (() => number) | undefined;
}

/** Bytes de un texto en UTF-8, sin armar el texto codificado. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * El tope de filas que se le pide a la fuente. Cuenta antes de filtrar: con un filtro de filas
 * cortaría las que la persona sí puede ver, así que ahí no hay tope y el motor deja de leer
 * cuando junta las visibles (ADR 0032). Lo usa también quien lanza un trabajo en la fuente para
 * recogerlo después (tarea 11), que tiene que pedir lo mismo.
 */
export function sourceRowLimit(
  limits: Pick<QueryLimits, "maxRows">,
  access: AccessDecision | null,
): number {
  return access?.rows.kind === "filtered" ? Number.MAX_SAFE_INTEGER : limits.maxRows + 1;
}

/**
 * Estima, ejecuta, lee y comprueba. Corta con un error de la fuente si se pasa de bytes o de
 * tiempo, y con `cancelled` si quien pidió dejó de esperar. Siempre cierra el resultado.
 */
export async function executeQuery(options: ExecuteOptions): Promise<QueryResult> {
  const { session, limits } = options;
  let { query } = options;
  const now = options.now ?? (() => performance.now());
  const started = now();
  // No decir la decisión no es lo mismo que "sin política": ahí no se ejecuta nada.
  const access = options.access;
  if (access === undefined) {
    throw new AppError("internal", "The access decision is missing", {
      details: { reason: "access_decision_missing" },
    });
  }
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
  // El tope de filas que recibe el conector cuenta antes de filtrar: con un filtro de filas
  // cortaría las que la persona sí puede ver. Ahí no se le pone tope, y el motor deja de leer
  // cuando junta las visibles. Siguen mandando el tiempo y los bytes leídos.
  const sourceRows = sourceRowLimit(limits, access);
  let cursor: ResultCursor | undefined;
  let opening: Promise<ResultCursor> | undefined;
  let estimatedBytesRead: number | null = null;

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
      // El umbral de aviso de la conexión (ADR 0090): con lo recién estimado, antes de ejecutar.
      passReadConfirmation(
        options.readConfirmation,
        estimatedBytesRead,
        rowsHeldBack(access) || rowsHeldBack(options.appliedAccess ?? null),
      );
    }

    const { prefilter } = options;
    /** La consulta sin filtrar, si lo que se va a pedir es la filtrada. */
    let entire: CompiledQuery | undefined;
    if (prefilter) {
      // Primero las columnas, sin filas: con ellas se sabe si el filtro se puede escribir igual.
      // La consulta del autor va dentro de otra, y no toda lo admite (un `show`, o dos columnas
      // con el mismo nombre en algunas fuentes): si la fuente no la entiende así, se lee como
      // está y la puerta filtra cada fila.
      try {
        opening = execute.call(
          session,
          {
            sql: prefilter.probe.sql,
            params: prefilter.probe.params,
            limits: {
              maxRows: 1,
              maxBatchRows: 1,
              timeoutMs: Math.max(1, Math.ceil(budget - (now() - started))),
              maxBytesRead: limits.maxBytesRead,
            },
          },
          call,
        );
        cursor = await untilAborted(opening, signal);
        const narrowed = prefilter.narrow(cursor.columns);
        await closeWithin(cursor, CLOSE_GRACE_MS);
        if (narrowed !== null) {
          assertParams(narrowed.params);
          entire = query;
          query = narrowed;
        }
      } catch (error) {
        if (signal.aborted || sourceErrorClass(error) !== "syntax") throw error;
      }
      cursor = undefined;
      opening = undefined;
    }

    const open = ({ sql, params }: CompiledQuery): Promise<ResultCursor> => {
      const timeoutMs = Math.max(1, Math.ceil(budget - (now() - started)));
      opening = execute.call(
        session,
        {
          sql,
          params,
          limits: {
            maxRows: sourceRows,
            maxBatchRows: Math.min(BATCH_ROWS, sourceRows),
            timeoutMs,
            maxBytesRead: limits.maxBytesRead,
          },
        },
        call,
      );
      return untilAborted(opening, signal);
    };
    try {
      cursor = await open(query);
    } catch (error) {
      // Una columna de un tipo que la fuente no sabe comparar así: se lee entera y filtra la puerta.
      if (entire === undefined || signal.aborted || sourceErrorClass(error) !== "syntax")
        throw error;
      cursor = await open(entire);
    }

    const types = checkColumns(cursor.columns);
    // La puerta se arma con las columnas de la fuente. Si la política no calza con ellas, corta
    // aquí, antes de leer una sola fila.
    const gate: AccessGate | null = access === null ? null : openAccessGate(access, cursor.columns);
    const columns: readonly ResultColumn[] = gate === null ? cursor.columns : gate.columns;
    const rows: Row[] = [];
    let resultBytes = utf8Length(JSON.stringify(columns));
    let truncatedBy: TruncatedBy | null = null;

    // Quien no recibe ninguna fila no lee ninguna: se queda con las columnas.
    reading: while (gate === null || gate.readsRows) {
      const batch: unknown = await untilAborted(cursor.next(), signal);
      if (batch === null) break;
      if (!Array.isArray(batch)) throw invalidResult("batch");
      for (const raw of batch) {
        const checked = checkRow(raw, types);
        // Primero la puerta: una fila que la persona no recibe no cuenta para ningún límite,
        // así que un resultado cortado no dice nada de las filas que no ve.
        const row = gate === null ? checked : gate.admit(checked);
        if (row === null) continue;
        if (rows.length >= limits.maxRows) {
          truncatedBy = "rows";
          break reading;
        }
        const size = utf8Length(JSON.stringify(row)) + 1;
        if (resultBytes + size > limits.maxResultBytes) {
          truncatedBy = "result_size";
          break reading;
        }
        rows.push(row);
        resultBytes += size;
      }
      const read = reported(cursor.stats().bytesRead);
      if (read !== null && read > limits.maxBytesRead) {
        throw limitError("limit_exceeded", "bytes_read", limits.maxBytesRead);
      }
      signal.throwIfAborted();
    }

    return {
      columns,
      rows,
      truncated: truncatedBy !== null,
      truncatedBy,
      stats: {
        rows: rows.length,
        resultBytes,
        bytesRead: reported(cursor.stats().bytesRead),
        estimatedBytesRead,
        durationMs: Math.max(0, Math.round(now() - started)),
      },
    };
  } catch (error) {
    if (deadline.signal.aborted) throw limitError("timeout", "time", limits.timeoutMs);
    if (caller?.aborted) throw cancelledError();
    throw error;
  } finally {
    clearTimeout(timer);
    // Un conector que no responde al cerrar no detiene la respuesta: cerrar la sesión, que es
    // de quien llama, suelta lo que quede.
    if (cursor !== undefined) await closeWithin(cursor, CLOSE_GRACE_MS);
    // Se dejó de esperar antes de que el conector entregara el resultado: si lo entrega
    // tarde, se cierra sin esperarlo.
    else opening?.then((late) => void closeWithin(late, CLOSE_GRACE_MS)).catch(() => {});
  }
}

/**
 * Corre `work` dentro de `timeoutMs`, con una señal que se activa al cumplirse el tiempo o
 * cuando quien pidió deja de esperar. En ese caso deja de esperar a `work`, responda o no:
 * lanza el error de tiempo (con `max: timeoutMs`) o `cancelled`, y si `work` termina tarde le
 * entrega lo que devolvió a `late`, para cerrarlo. Es para abrir la sesión, que el conector
 * puede no responder nunca.
 *
 * `elapsedMs` es lo que ya se gastó del tiempo antes de llamar (por ejemplo, esperando a otra
 * petición que calculaba lo mismo, ADR 0041): se descuenta, y el error sigue diciendo el límite
 * entero.
 */
export async function withinTime<T>(
  timeoutMs: number,
  signal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
  late: (value: T) => void,
  elapsedMs = 0,
): Promise<T> {
  const deadline = new AbortController();
  const budget = timeoutMs - Math.max(0, elapsedMs);
  const timer = setTimeout(() => deadline.abort(), Math.max(0, budget));
  if (budget <= 0) deadline.abort();
  const combined =
    signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal]);
  let pending: Promise<T> | undefined;
  try {
    combined.throwIfAborted();
    pending = work(combined);
    return await untilAborted(pending, combined);
  } catch (error) {
    if (combined.aborted) pending?.then(late, () => {});
    if (deadline.signal.aborted) throw limitError("timeout", "time", timeoutMs);
    if (signal?.aborted) throw cancelledError();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Cuánto se espera a que un conector cierre algo antes de seguir sin él. */
export const CLOSE_GRACE_MS = 2000;

/** Cierra y espera a lo más `ms`. Un error al cerrar no tapa el resultado ni el error de antes. */
export async function closeWithin(target: { close(): Promise<void> }, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([Promise.resolve(target.close()).catch(() => {}), waited]);
  } catch {
    // `close` lanzó antes de devolver una promesa.
  } finally {
    clearTimeout(timer);
  }
}

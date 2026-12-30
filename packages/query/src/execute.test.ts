/**
 * Running with limits and normalizing. It runs against the fake SQL source and against hand-made
 * sessions that do not meet the contract: the engine counts even if the connector does not. The
 * data is made up.
 */
import {
  type Capability,
  type ColumnInfo,
  type ConnectorSession,
  type ExecuteRequest,
  type QueryParam,
  type ResultCursor,
  type Row,
  SourceError,
} from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  MEMORY_SQL_MANIFEST,
  type MemorySource,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import { AppError, isAppError } from "@mixto/core";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  closeWithin,
  executeQuery,
  narrowLimits,
  passReadConfirmation,
  type QueryLimits,
  type ReadConfirmation,
  type ReadConfirmationPassed,
  rowsHeldBack,
  utf8Length,
  withinTime,
} from "./execute";

const CEILING: QueryLimits = {
  maxRows: 100_000,
  timeoutMs: 60_000,
  maxResultBytes: 50 * 1024 * 1024,
  maxBytesRead: 10 * 1024 ** 3,
};

const ORDERS = 'select * from "tienda"."pedidos"';
const CUSTOMERS = 'select * from "tienda"."clientes"';
const CONFIG = { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD };
const CAPABILITIES: readonly Capability[] = MEMORY_SQL_MANIFEST.capabilities;

const opened: ConnectorSession[] = [];
afterEach(async () => {
  for (const session of opened.splice(0)) await session.close();
});

async function memorySession(source: MemorySource = createSampleSource()) {
  const connector = createMemorySqlConnector([source]);
  const context = createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } });
  const session = await connector.open(CONFIG, context);
  opened.push(session);
  return { session, source };
}

const run = (
  session: ConnectorSession,
  sql: string,
  limits: Partial<QueryLimits> = {},
  extra: {
    params?: QueryParam[];
    signal?: AbortSignal;
    capabilities?: readonly Capability[];
    elapsedMs?: number;
  } = {},
) =>
  executeQuery({
    session,
    capabilities: extra.capabilities ?? CAPABILITIES,
    query: { sql, params: extra.params ?? [] },
    limits: narrowLimits(CEILING, limits),
    // These tests are of the engine without a policy; those of the door are in `access.test.ts`.
    access: null,
    signal: extra.signal,
    elapsedMs: extra.elapsedMs,
  });

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { code: error.code, details: error.details, message: error.message };
  }
  throw new Error("expected an error");
}

/** A hand-made session: it delivers what it is told and notes what happened. */
function handMade(options: {
  columns?: readonly ColumnInfo[];
  /**
   * The batches it delivers, one per call. The type is the contract's, but the engine does not
   * trust it: the "normalize" tests send values without their shape and something that is not a
   * row.
   */
  batches?: readonly (readonly Row[])[];
  bytesPerBatch?: number;
  /** The batch never arrives and the signal is not listened to. */
  stuck?: boolean;
  estimate?: number;
}) {
  const seen: { requests: ExecuteRequest[]; closed: number; batchesRead: number } = {
    requests: [],
    closed: 0,
    batchesRead: 0,
  };
  const columns = options.columns ?? [{ name: "n", type: "integer" }];
  const session: ConnectorSession = {
    async close() {},
    async estimate() {
      return { bytesRead: options.estimate ?? 0 };
    },
    async execute(request): Promise<ResultCursor> {
      seen.requests.push(request);
      const batches = [...(options.batches ?? [])];
      let read = 0;
      return {
        columns,
        next() {
          if (options.stuck) return new Promise(() => {});
          const batch = batches.shift();
          if (batch === undefined) return Promise.resolve(null);
          seen.batchesRead += 1;
          read += options.bytesPerBatch ?? 0;
          return Promise.resolve(batch);
        },
        stats: () => ({ bytesRead: read }),
        async close() {
          seen.closed += 1;
        },
      };
    },
  };
  return { session, seen };
}

describe("los límites", () => {
  it("se bajan, nunca se suben", () => {
    expect(narrowLimits(CEILING, { maxRows: 10 }, null, { maxRows: 50, timeoutMs: 1000 })).toEqual({
      ...CEILING,
      maxRows: 10,
      timeoutMs: 1000,
    });
    expect(narrowLimits(CEILING, { maxRows: 10 ** 9, maxBytesRead: 10 ** 15 })).toEqual(CEILING);
  });

  it("solo enteros desde 1", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => narrowLimits(CEILING, { maxRows: bad })).toThrow("whole number");
    }
    expect(() => narrowLimits({ ...CEILING, timeoutMs: 0 })).toThrow("installation");
  });
});

describe("una consulta de punta a punta", () => {
  it("trae columnas y filas en su forma común", async () => {
    const { session } = await memorySession();
    const result = await run(session, ORDERS);
    expect(result.columns.map((c) => [c.name, c.type])).toEqual([
      ["id", "integer"],
      ["cliente", "text"],
      ["total", "decimal"],
      ["peso", "float"],
      ["pagado", "boolean"],
      ["dia", "date"],
      ["creado", "datetime"],
      ["hora", "time"],
      ["extra", "json"],
      ["firma", "binary"],
    ]);
    expect(result.rows).toHaveLength(3);
    expect(result.rows[1]?.[0]).toBe("9007199254740993");
    expect(result.truncated).toBe(false);
    expect(result.truncatedBy).toBeNull();
    expect(result.stats.rows).toBe(3);
    expect(result.stats.bytesRead).toBeGreaterThan(0);
    expect(result.stats.estimatedBytesRead).toBeGreaterThan(0);
    expect(result.stats.resultBytes).toBe(
      utf8Length(JSON.stringify(result.columns)) +
        result.rows.reduce((total, row) => total + utf8Length(JSON.stringify(row)) + 1, 0),
    );
  });

  it("manda los valores aparte", async () => {
    const { session } = await memorySession();
    const result = await run(
      session,
      `${CUSTOMERS} where "region" = $1`,
      {},
      {
        params: [{ name: "p1", type: "text", value: "norte" }],
      },
    );
    expect(result.rows.map((row) => row[0])).toEqual(["Ana Rojas", "Marta Gil"]);
  });

  it("un error de la fuente sale tal cual, con su clase", async () => {
    const { session } = await memorySession();
    const error = await failure(run(session, 'select * from "tienda"."no_existe"'));
    expect(error).toMatchObject({ code: "source_error", details: { errorClass: "syntax" } });
  });
});

describe("filas", () => {
  it("se pide una de más y se corta en el límite", async () => {
    const { session } = await memorySession();
    const result = await run(session, CUSTOMERS, { maxRows: 2 });
    expect(result.rows).toHaveLength(2);
    expect(result.truncated).toBe(true);
    expect(result.truncatedBy).toBe("rows");
  });

  it("justo en el límite no está truncado", async () => {
    const { session } = await memorySession();
    const result = await run(session, CUSTOMERS, { maxRows: 5 });
    expect(result.rows).toHaveLength(5);
    expect(result.truncated).toBe(false);
  });

  it("aunque el conector entregue de más", async () => {
    const { session, seen } = handMade({
      batches: [Array.from({ length: 50 }, (_, n) => [n])],
    });
    const result = await run(session, "select n", { maxRows: 10 });
    expect(seen.requests[0]?.limits).toMatchObject({ maxRows: 11, maxBatchRows: 11 });
    expect(result.rows).toHaveLength(10);
    expect(result.truncatedBy).toBe("rows");
    expect(seen.closed).toBe(1);
  });

  it("deja de leer cuando corta", async () => {
    const { session, seen } = handMade({ batches: [[[1], [2]], [[3], [4]], [[5]]] });
    await run(session, "select n", { maxRows: 2 });
    expect(seen.batchesRead).toBe(2);
  });
});

describe("tamaño del resultado", () => {
  it("corta en la fila que no cabe, y no viaja al conector", async () => {
    const { session, seen } = handMade({
      columns: [{ name: "t", type: "text" }],
      batches: [Array.from({ length: 20 }, () => ["x".repeat(100)])],
    });
    const result = await run(session, "select t", { maxResultBytes: 1000 });
    expect(result.truncatedBy).toBe("result_size");
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rows.length).toBeLessThan(20);
    expect(result.stats.resultBytes).toBeLessThanOrEqual(1000);
    expect(seen.requests[0]?.limits).not.toHaveProperty("maxResultBytes");
  });

  it("cuenta bytes, no caracteres", () => {
    expect(utf8Length("aé東🧪")).toBe(1 + 2 + 3 + 4);
    expect(utf8Length("\ud800")).toBe(3);
  });
});

describe("bytes leídos", () => {
  it("se estima antes y no se ejecuta lo que se pasa", async () => {
    const { session, source } = await memorySession();
    const error = await failure(run(session, ORDERS, { maxBytesRead: 10 }));
    expect(error).toMatchObject({
      code: "source_error",
      details: { errorClass: "limit_exceeded", limit: "bytes_read", max: 10 },
    });
    expect(source.activity.queries).toBe(0);
  });

  it("sin estimar, corta con lo que informa la fuente", async () => {
    const { session, seen } = handMade({
      batches: [[[1]], [[2]], [[3]]],
      bytesPerBatch: 600,
    });
    const error = await failure(
      run(session, "select n", { maxBytesRead: 1000 }, { capabilities: [] }),
    );
    expect(error.details).toMatchObject({ errorClass: "limit_exceeded", limit: "bytes_read" });
    expect(seen.batchesRead).toBe(2);
    expect(seen.closed).toBe(1);
  });

  it("solo estima el conector que lo declara", async () => {
    const { session } = handMade({ batches: [[[1]]], estimate: 10 ** 12 });
    const result = await run(session, "select n", { maxBytesRead: 1000 }, { capabilities: [] });
    expect(result.stats.estimatedBytesRead).toBeNull();
  });
});

describe("confirmar una lectura grande (umbral de aviso de la conexión, ADR 0090)", () => {
  const confirmed = (
    estimate: number,
    readConfirmation: ReadConfirmation | undefined,
    access: Parameters<typeof executeQuery>[0]["access"] = null,
    columns?: readonly ColumnInfo[],
    batches: readonly (readonly Row[])[] = [[[1]]],
  ) => {
    const made = handMade({ estimate, batches, ...(columns ? { columns } : {}) });
    const outcome = executeQuery({
      session: made.session,
      capabilities: ["estimate"],
      query: { sql: "select 1", params: [] },
      limits: CEILING,
      access,
      readConfirmation,
    });
    return { ...made, outcome };
  };

  it("bajo el umbral ejecuta; en el umbral, sin lo aceptado, no llega a ejecutar", async () => {
    const under = confirmed(999, { thresholdBytes: 1000 });
    expect((await under.outcome).rows).toEqual([[1]]);
    const at = confirmed(1000, { thresholdBytes: 1000 });
    expect(await failure(at.outcome)).toMatchObject({
      code: "conflict",
      details: {
        reason: "read_confirmation_required",
        confirmReadBytes: 1000,
        estimatedBytesRead: 1000,
        withheld: false,
      },
    });
    expect(at.seen.requests).toHaveLength(0);
  });

  it("sin umbral en la conexión no se pide nada", async () => {
    const free = confirmed(10 ** 9, undefined);
    expect((await free.outcome).rows).toEqual([[1]]);
  });

  it("lo aceptado cubre hasta ese número, y avisa que se confirmó", async () => {
    const passed: ReadConfirmationPassed[] = [];
    const onPassed = (one: ReadConfirmationPassed) => passed.push(one);
    const exact = confirmed(5000, {
      thresholdBytes: 1000,
      accepted: { bytesRead: 5000 },
      onPassed,
    });
    await exact.outcome;
    expect(passed).toEqual([{ outcome: "confirmed", estimatedBytesRead: 5000 }]);
    const grown = confirmed(5001, { thresholdBytes: 1000, accepted: { bytesRead: 5000 } });
    expect((await failure(grown.outcome)).details).toMatchObject({ estimatedBytesRead: 5001 });
    expect(grown.seen.requests).toHaveLength(0);
    // Under the threshold there is nothing to confirm: it does not warn.
    const small = confirmed(10, { thresholdBytes: 1000, accepted: { bytesRead: 5000 }, onPassed });
    await small.outcome;
    expect(passed).toHaveLength(1);
  });

  it("el tope de lectura va primero: lo que lo pasa se corta aunque esté aceptado", async () => {
    const over = confirmed(CEILING.maxBytesRead + 1, {
      thresholdBytes: 1000,
      accepted: { bytesRead: CEILING.maxBytesRead + 1 },
    });
    expect((await failure(over.outcome)).details).toMatchObject({ limit: "bytes_read" });
  });

  it("sin bytes informados se pide confirmar, y solo vale aceptar sin número", () => {
    const ask = (accepted?: { bytesRead: number | null }) => () =>
      passReadConfirmation({ thresholdBytes: 1000, accepted }, null, false);
    expect(ask()).toThrow("confirmation");
    expect(ask({ bytesRead: 5000 })).toThrow("confirmation");
    expect(ask({ bytesRead: null })).not.toThrow();
    // And accepting without a number does not cover a number that was reported.
    expect(() =>
      passReadConfirmation({ thresholdBytes: 1000, accepted: { bytesRead: null } }, 2000, false),
    ).toThrow("confirmation");
  });

  it("con un filtro de filas el rechazo no lleva el número, y ningún número aceptado lo sondea", async () => {
    const columns: ColumnInfo[] = [{ name: "region", type: "text" }];
    const access = {
      rows: { kind: "filtered", filters: [{ column: "region", type: "text", values: ["norte"] }] },
      masked: [],
      hidden: [],
      required: ["region"],
      compared: [{ column: "region", type: "text" }],
    } as unknown as NonNullable<Parameters<typeof executeQuery>[0]["access"]>;
    const blind = confirmed(5000, { thresholdBytes: 1000 }, access, columns, [[["norte"]]]);
    expect((await failure(blind.outcome)).details).toMatchObject({
      reason: "read_confirmation_required",
      estimatedBytesRead: null,
      withheld: true,
    });
    for (const bytesRead of [1, 5000, 10 ** 9]) {
      expect(() =>
        passReadConfirmation({ thresholdBytes: 1000, accepted: { bytesRead } }, 5000, true),
      ).toThrow("confirmation");
    }
    expect(() =>
      passReadConfirmation({ thresholdBytes: 1000, accepted: { bytesRead: null } }, 5000, true),
    ).not.toThrow();
  });

  it("a quien no le llega ninguna fila tampoco se le dice el número", async () => {
    const columns: ColumnInfo[] = [{ name: "region", type: "text" }];
    const none = {
      rows: { kind: "none" },
      masked: [],
      hidden: [],
      required: ["region"],
      compared: [{ column: "region", type: "text" }],
    } as unknown as NonNullable<Parameters<typeof executeQuery>[0]["access"]>;
    const blind = confirmed(5000, { thresholdBytes: 1000 }, none, columns, [[["norte"]]]);
    expect((await failure(blind.outcome)).details).toMatchObject({
      reason: "read_confirmation_required",
      estimatedBytesRead: null,
      withheld: true,
    });
    expect(blind.seen.requests).toHaveLength(0);
    // Both ways of not receiving all rows count; seeing all, or having no policy, no.
    expect(rowsHeldBack(none)).toBe(true);
    expect(rowsHeldBack({ ...none, rows: { kind: "filtered", filters: [] } })).toBe(true);
    expect(rowsHeldBack({ ...none, rows: { kind: "all" } })).toBe(false);
    expect(rowsHeldBack(null)).toBe(false);
  });

  it("sin nadie que confirme sigue, y avisa a quien llama para que lo anote", async () => {
    const passed: ReadConfirmationPassed[] = [];
    const alone = confirmed(5000, {
      thresholdBytes: 1000,
      unattended: true,
      onPassed: (one) => passed.push(one),
    });
    expect((await alone.outcome).rows).toEqual([[1]]);
    expect(passed).toEqual([{ outcome: "unattended", estimatedBytesRead: 5000 }]);
  });

  it("una fuente que no estima ejecuta directo, tenga o no umbral su conexión", async () => {
    const made = handMade({ estimate: 10 ** 9, batches: [[[1]]] });
    const result = await executeQuery({
      session: made.session,
      capabilities: [],
      query: { sql: "select 1", params: [] },
      limits: CEILING,
      access: null,
      readConfirmation: { thresholdBytes: 1000 },
    });
    expect(result.rows).toEqual([[1]]);
  });
});

describe("tiempo", () => {
  it("corta una fuente lenta", async () => {
    const { session, source } = await memorySession(createSampleSource({ batchDelayMs: 200 }));
    const started = Date.now();
    const error = await failure(run(session, ORDERS, { timeoutMs: 50 }));
    expect(error).toMatchObject({
      code: "source_error",
      details: { errorClass: "timeout", limit: "time", max: 50 },
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(source.activity.cancelled).toBe(1);
  });

  it("no espera a un conector que no responde ni escucha la señal", async () => {
    const { session, seen } = handMade({ stuck: true });
    const started = Date.now();
    const error = await failure(run(session, "select n", { timeoutMs: 50 }));
    expect(error.details).toMatchObject({ errorClass: "timeout", limit: "time" });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(seen.closed).toBe(1);
  });

  it("un resultado que el conector entrega tarde se cierra", async () => {
    let closed = 0;
    const session: ConnectorSession = {
      async close() {},
      async execute(): Promise<ResultCursor> {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return {
          columns: [{ name: "n", type: "integer" }],
          next: () => Promise.resolve(null),
          stats: () => ({}),
          async close() {
            closed += 1;
          },
        };
      },
    };
    const error = await failure(run(session, "select n", { timeoutMs: 30 }));
    expect(error.details).toMatchObject({ errorClass: "timeout", limit: "time" });
    expect(closed).toBe(0);
    await vi.waitFor(() => expect(closed).toBe(1));
  });

  it("el conector recibe el tiempo que queda", async () => {
    const { session, seen } = handMade({ batches: [] });
    await run(session, "select n", { timeoutMs: 5000 });
    const sent = seen.requests[0]?.limits.timeoutMs ?? 0;
    expect(sent).toBeGreaterThan(4000);
    expect(sent).toBeLessThanOrEqual(5000);
  });

  it("descuenta lo que ya se usó al abrir la sesión", async () => {
    const { session, seen } = handMade({ batches: [] });
    await run(session, "select n", { timeoutMs: 5000 }, { elapsedMs: 4000 });
    const sent = seen.requests[0]?.limits.timeoutMs ?? 0;
    expect(sent).toBeGreaterThan(0);
    expect(sent).toBeLessThanOrEqual(1000);
  });

  it("sin tiempo que quede no llega al conector, y el error dice el límite entero", async () => {
    const { session, seen } = handMade({ batches: [[[1]]] });
    const error = await failure(run(session, "select n", { timeoutMs: 500 }, { elapsedMs: 600 }));
    expect(error.details).toEqual({ errorClass: "timeout", limit: "time", max: 500 });
    expect(seen.requests).toHaveLength(0);
  });

  it("con tiempo ya gastado, el motor corta en lo que queda aunque el conector no se corte solo, y el error dice el límite entero", async () => {
    // Whoever waited for another request computing the same arrives with part of its time spent (ADR 0041).
    // This connector never delivers and does not listen to the signal: the only thing that cuts it is the
    // engine timer. `query-cache.test.ts` checks that the wait arrives here as `elapsedMs`; this one, that
    // the cut comes from what is left and not from the whole limit (review, ADR 0168). The timers are fake:
    // nothing depends on how long the machine takes.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { session, seen } = handMade({ stuck: true, batches: [[[1]]] });
    let ended = false;
    const outcome = failure(
      run(session, "select n", { timeoutMs: 5000 }, { elapsedMs: 4000 }),
    ).finally(() => {
      ended = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(seen.requests).toHaveLength(1);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toBe(true);
    expect((await outcome).details).toEqual({ errorClass: "timeout", limit: "time", max: 5000 });
  });
});

describe("abrir dentro del tiempo", () => {
  const never = () => new Promise<{ close(): Promise<void> }>(() => {});

  it("entrega lo que abrió a tiempo", async () => {
    const value = await withinTime(
      1000,
      undefined,
      async () => "abierta",
      () => {},
    );
    expect(value).toBe("abierta");
  });

  it("no espera a quien no abre, y cierra lo que abre tarde", async () => {
    const started = Date.now();
    const error = await failure(withinTime(50, undefined, never, () => {}));
    expect(error).toMatchObject({
      code: "source_error",
      details: { errorClass: "timeout", limit: "time", max: 50 },
    });
    expect(Date.now() - started).toBeLessThan(1000);

    let release: (value: string) => void = () => {};
    const closed: string[] = [];
    const slow = await failure(
      withinTime(
        30,
        undefined,
        () =>
          new Promise<string>((resolve) => {
            release = resolve;
          }),
        (late) => closed.push(late),
      ),
    );
    expect(slow.details).toMatchObject({ limit: "time" });
    release("tardía");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closed).toEqual(["tardía"]);
  });

  it("descuenta lo que ya se gastó del tiempo, y el error dice el límite entero (revisión)", async () => {
    // A request that already waited 950 of its 1000 ms (for example, for another computing the
    // same) has 50 ms to open, not 1000.
    const started = Date.now();
    const error = await failure(withinTime(1000, undefined, never, () => {}, 950));
    expect(error.details).toEqual({ errorClass: "timeout", limit: "time", max: 1000 });
    expect(Date.now() - started).toBeLessThan(500);
    // With no time at all, it does not even start.
    let called = false;
    const spent = await failure(
      withinTime(
        1000,
        undefined,
        () => {
          called = true;
          return never();
        },
        () => {},
        1000,
      ),
    );
    expect(spent.details).toMatchObject({ errorClass: "timeout", max: 1000 });
    expect(called).toBe(false);
  });

  it("quien pide deja de esperar, y la señal le llega al conector", async () => {
    const controller = new AbortController();
    let received: AbortSignal | undefined;
    setTimeout(() => controller.abort(), 20);
    const error = await failure(
      withinTime(
        5000,
        controller.signal,
        (signal) => {
          received = signal;
          return never();
        },
        () => {},
      ),
    );
    expect(error.details).toEqual({ reason: "cancelled" });
    expect(received?.aborted).toBe(true);
  });

  it("un error al abrir sale tal cual", async () => {
    const error = await failure(
      withinTime(
        1000,
        undefined,
        () => Promise.reject(new AppError("not_found", "Connection not found")),
        () => {},
      ),
    );
    expect(error.code).toBe("not_found");
  });
});

describe("cancelar", () => {
  it("quien pide deja de esperar", async () => {
    const { session, source } = await memorySession(createSampleSource({ batchDelayMs: 200 }));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const error = await failure(run(session, ORDERS, {}, { signal: controller.signal }));
    expect(error.details).toEqual({ reason: "cancelled" });
    expect(source.activity.cancelled).toBe(1);
  });

  it("el llamado en curso se cancela antes de cerrar el resultado, por tiempo o por quien pide", async () => {
    /**
     * A session whose batch never arrives: it notes when the cut reaches it and when it is closed.
     */
    const listening = (events: string[]): ConnectorSession => ({
      async close() {
        events.push("close-session");
      },
      async execute(_request, call) {
        return {
          columns: [{ name: "n", type: "integer" }],
          next() {
            call.signal.addEventListener("abort", () => events.push("cancel"), { once: true });
            return new Promise(() => {});
          },
          stats: () => ({}),
          async close() {
            events.push("close-result");
          },
        };
      },
    });
    const byTime: string[] = [];
    await failure(run(listening(byTime), "select n", { timeoutMs: 30 }));
    expect(byTime).toEqual(["cancel", "close-result"]);

    const byCaller: string[] = [];
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    await failure(run(listening(byCaller), "select n", {}, { signal: controller.signal }));
    expect(byCaller).toEqual(["cancel", "close-result"]);
  });

  it("antes de empezar", async () => {
    const { session, seen } = handMade({ batches: [[[1]]] });
    const controller = new AbortController();
    controller.abort();
    const error = await failure(run(session, "select n", {}, { signal: controller.signal }));
    expect(error.details).toEqual({ reason: "cancelled" });
    expect(seen.requests).toHaveLength(0);
  });
});

describe("normalizar", () => {
  const broken: [string, readonly ColumnInfo[], readonly Row[]][] = [
    ["un entero como decimal", [{ name: "n", type: "integer" }], [[1.5]]],
    ["un decimal sin su forma", [{ name: "d", type: "decimal" }], [["1e3"]]],
    ["una fecha que no existe", [{ name: "f", type: "date" }], [["2031-02-30"]]],
    [
      "una fila corta",
      [
        { name: "a", type: "text" },
        { name: "b", type: "text" },
      ],
      [["a"]],
    ],
    // The only value that does not fit the type of a row: it is forced on purpose, to see that the
    // engine does not trust the contract.
    ["algo que no es fila", [{ name: "a", type: "text" }], ["a" as unknown as Row]],
    ["un tipo que no existe", [{ name: "a", type: "money" as "text" }], [["1"]]],
  ];
  for (const [name, columns, rows] of broken) {
    it(`${name} es una falla del conector`, async () => {
      const { session, seen } = handMade({ columns, batches: [rows] });
      const error = await failure(run(session, "select 1"));
      expect(error).toMatchObject({ code: "internal", details: { reason: "invalid_result" } });
      expect(error.message).not.toContain("2031");
      expect(seen.closed).toBe(1);
    });
  }

  it("un valor que va a la fuente sin su forma no sale", async () => {
    const { session, seen } = handMade({ batches: [] });
    const error = await failure(
      run(session, "select $1", {}, { params: [{ name: "p1", type: "decimal", value: "01.5" }] }),
    );
    expect(error.details).toEqual({ reason: "invalid_parameter_value" });
    expect(seen.requests).toHaveLength(0);
  });

  it("una sesión que no ejecuta consultas", async () => {
    const error = await failure(run({ async close() {} }, "select 1"));
    expect(error.details).toEqual({ reason: "not_a_query_source" });
  });
});

describe("cerrar", () => {
  it("no espera de más a quien no cierra", async () => {
    const started = Date.now();
    await closeWithin({ close: () => new Promise(() => {}) }, 30);
    await closeWithin(
      {
        close: () => {
          throw new Error("x");
        },
      },
      30,
    );
    await closeWithin({ close: () => Promise.reject(new Error("x")) }, 30);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe("el permiso por fila puesto en la fuente", () => {
  const source = { sql: "select 1", params: [] };
  const narrowed = { sql: "select 2", params: [] };
  const prefilter = (given: typeof narrowed | null) => ({
    probe: { sql: "select 0", params: [] },
    narrow: () => given,
  });
  const read = async (given: typeof narrowed | null) => {
    const made = handMade({ batches: [[[1]]] });
    await executeQuery({
      session: made.session,
      capabilities: [],
      query: source,
      limits: CEILING,
      access: null,
      prefilter: prefilter(given),
    });
    return made.seen;
  };

  it("pide primero las columnas y después corre la consulta filtrada", async () => {
    const seen = await read(narrowed);
    expect(seen.requests.map((request) => request.sql)).toEqual(["select 0", "select 2"]);
    expect(seen.closed).toBe(2);
  });

  it("si no se puede escribir igual, corre la de siempre", async () => {
    const seen = await read(null);
    expect(seen.requests.map((request) => request.sql)).toEqual(["select 0", "select 1"]);
  });

  const failing = (error: unknown, on = "select 0") => {
    const made = handMade({ batches: [[[1]]] });
    const open = made.session.execute;
    if (open === undefined) throw new Error("the hand made session executes");
    made.session.execute = async (request, context) => {
      if (request.sql !== on) return open.call(made.session, request, context);
      made.seen.requests.push(request);
      throw error;
    };
    const outcome = executeQuery({
      session: made.session,
      capabilities: [],
      query: source,
      limits: CEILING,
      access: null,
      prefilter: prefilter(narrowed),
    });
    return { outcome, seen: made.seen };
  };

  it("una consulta que la fuente no sabe envolver se lee como está", async () => {
    const { outcome, seen } = failing(new SourceError("syntax", "no se puede envolver"));
    expect((await outcome).rows).toEqual([[1]]);
    expect(seen.requests.map((request) => request.sql)).toEqual(["select 0", "select 1"]);
  });

  it("si la fuente no entiende la consulta filtrada, se lee entera y filtra la puerta", async () => {
    const { outcome, seen } = failing(new SourceError("syntax", "no compara así"), "select 2");
    expect((await outcome).rows).toEqual([[1]]);
    expect(seen.requests.map(({ sql }) => sql)).toEqual(["select 0", "select 2", "select 1"]);
  });

  it("otra falla de la consulta filtrada se informa, sin leer entera", async () => {
    const { outcome, seen } = failing(new SourceError("timeout", "se pasó"), "select 2");
    expect((await failure(outcome)).details.errorClass).toBe("timeout");
    expect(seen.requests.map(({ sql }) => sql)).toEqual(["select 0", "select 2"]);
  });

  it("otra falla de la fuente al pedir las columnas se informa", async () => {
    const { outcome, seen } = failing(new SourceError("unavailable", "se cayó"));
    expect((await failure(outcome)).details.errorClass).toBe("unavailable");
    expect(seen.requests).toHaveLength(1);
  });

  it("el aviso de lectura grande se decide antes de mandar nada", async () => {
    const made = handMade({ estimate: 1000, batches: [] });
    const outcome = executeQuery({
      session: made.session,
      capabilities: ["estimate"],
      query: source,
      limits: CEILING,
      access: null,
      readConfirmation: { thresholdBytes: 1000 },
      prefilter: prefilter(narrowed),
    });
    expect((await failure(outcome)).details.reason).toBe("read_confirmation_required");
    expect(made.seen.requests).toHaveLength(0);
  });
});

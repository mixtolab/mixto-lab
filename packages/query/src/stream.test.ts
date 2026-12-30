/**
 * Reading a result by batches to save it (ADR 0269): it arrives whole or fails, and what it returns
 * brings no rows. It runs against the fake SQL source and against hand-made sessions that do not
 * meet the contract. The data is made up.
 */
import type { ColumnInfo, ConnectorSession, ResultCursor, Row } from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  MEMORY_SQL_MANIFEST,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import { isAppError } from "@mixto/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { executeQuery } from "./execute";
import { type ResultStream, type StreamOptions, streamQuery } from "./stream";

const LIMITS = { maxRows: 100_000, timeoutMs: 60_000, maxBytesRead: 10 * 1024 ** 3 };
const NUMBERS: ColumnInfo[] = [{ name: "n", type: "integer", sourceType: "bigint" }];

/** Gathers what arrives, as whoever saves would. */
async function collect(stream: ResultStream): Promise<Row[]> {
  const rows: Row[] = [];
  for await (const batch of stream.batches) rows.push(...batch);
  return rows;
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { code: error.code, ...error.details };
  }
  throw new Error("expected an error");
}

/** A session that delivers the batches it is told and notes whether it closed the result. */
function handMade(options: {
  batches: readonly (readonly Row[])[];
  bytesPerBatch?: number;
  estimate?: number;
  /** After the last batch it never answers. */
  stuck?: boolean;
}) {
  const seen = { closed: 0, asked: 0, maxRows: 0 };
  const session: ConnectorSession = {
    execute: async (request): Promise<ResultCursor> => {
      seen.maxRows = request.limits.maxRows;
      let index = 0;
      return {
        columns: NUMBERS,
        next: async () => {
          seen.asked += 1;
          const batch = options.batches[index];
          index += 1;
          if (batch !== undefined) return batch;
          return options.stuck ? new Promise<never>(() => {}) : null;
        },
        stats: () => ({ bytesRead: index * (options.bytesPerBatch ?? 0) }),
        close: async () => {
          seen.closed += 1;
        },
      };
    },
    estimate: async () => ({ bytesRead: options.estimate ?? 0 }),
    close: async () => {},
  };
  return { session, seen };
}

const options = (session: ConnectorSession, more: Partial<StreamOptions> = {}): StreamOptions => ({
  session,
  capabilities: [],
  query: { sql: "select n", params: [] },
  limits: LIMITS,
  ...more,
});

describe("leer un resultado por lotes para guardarlo", () => {
  it("entrega las mismas columnas y filas que una consulta, y devuelve cuentas", async () => {
    const connector = createMemorySqlConnector([createSampleSource()]);
    const context = createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } });
    const session = await connector.open(
      { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
      context,
    );
    onTestFinished(() => session.close());
    const query = { sql: 'select * from "tienda"."pedidos"', params: [] };
    const capabilities = MEMORY_SQL_MANIFEST.capabilities;
    const whole = await executeQuery({
      session,
      capabilities,
      query,
      limits: { ...LIMITS, maxResultBytes: 1024 ** 3 },
      access: null,
    });
    const read = await streamQuery(options(session, { capabilities, query }), async (stream) => ({
      columns: stream.columns,
      rows: await collect(stream),
    }));
    expect(read.value.columns).toEqual(whole.columns);
    expect(read.value.rows).toEqual(whole.rows);
    expect(read.stats.rows).toBe(whole.rows.length);
    expect(whole.rows.length).toBeGreaterThan(0);
  });

  it("no trunca: una fila de más es un error, y el tope justo entra", async () => {
    const three = [[[1], [2]], [[3]]];
    const fits = handMade({ batches: three });
    const read = await streamQuery(
      options(fits.session, { limits: { ...LIMITS, maxRows: 3 } }),
      collect,
    );
    expect(read.value).toEqual([[1], [2], [3]]);
    // One more is asked of the source, to know whether there was any.
    expect(fits.seen.maxRows).toBe(4);
    const over = handMade({ batches: three });
    const refused = streamQuery(
      options(over.session, { limits: { ...LIMITS, maxRows: 2 } }),
      collect,
    );
    expect(await failure(refused)).toEqual({
      code: "validation_failed",
      reason: "too_many_rows",
      maxRows: 2,
    });
    expect(over.seen.closed).toBe(1);
  });

  it("corta por bytes, estimados y leídos", async () => {
    const limits = { ...LIMITS, maxBytesRead: 100 };
    const estimated = handMade({ batches: [[[1]]], estimate: 101 });
    expect(
      await failure(
        streamQuery(options(estimated.session, { limits, capabilities: ["estimate"] }), collect),
      ),
    ).toMatchObject({ limit: "bytes_read", max: 100 });
    expect(estimated.seen.asked).toBe(0);
    const read = handMade({ batches: [[[1]], [[2]], [[3]]], bytesPerBatch: 60 });
    expect(await failure(streamQuery(options(read.session, { limits }), collect))).toMatchObject({
      limit: "bytes_read",
    });
    expect(read.seen.asked).toBe(2);
  });

  it("una lectura grande pide confirmación antes de ejecutar", async () => {
    const { session, seen } = handMade({ batches: [[[1]]], estimate: 50 });
    const ask = { capabilities: ["estimate"] as const };
    const refused = streamQuery(
      options(session, { ...ask, readConfirmation: { thresholdBytes: 50 } }),
      collect,
    );
    expect(await failure(refused)).toMatchObject({
      reason: "read_confirmation_required",
      estimatedBytesRead: 50,
    });
    expect(seen.asked).toBe(0);
    const accepted = await streamQuery(
      options(session, {
        ...ask,
        readConfirmation: { thresholdBytes: 50, accepted: { bytesRead: 50 } },
      }),
      collect,
    );
    expect(accepted.value).toEqual([[1]]);
  });

  it("una fuente que deja de contestar se corta en su tiempo, y quien guarda se entera", async () => {
    const { session, seen } = handMade({ batches: [[[1]]], stuck: true });
    let told = false;
    const cut = streamQuery(
      options(session, { limits: { ...LIMITS, timeoutMs: 40 } }),
      async (stream) => {
        stream.signal.addEventListener("abort", () => {
          told = true;
        });
        return collect(stream);
      },
    );
    expect(await failure(cut)).toMatchObject({ errorClass: "timeout", limit: "time", max: 40 });
    expect(told).toBe(true);
    expect(seen.closed).toBe(1);
  });

  it("cancelar corta la lectura", async () => {
    const controller = new AbortController();
    const { session } = handMade({ batches: [[[1]]], stuck: true });
    const cut = streamQuery(options(session, { signal: controller.signal }), async (stream) => {
      for await (const batch of stream.batches) {
        expect(batch).toEqual([[1]]);
        controller.abort();
      }
    });
    expect(await failure(cut)).toEqual({ code: "conflict", reason: "cancelled" });
  });

  it("un valor sin su forma es una falla del conector", async () => {
    const { session } = handMade({ batches: [[["no es un número"]]] });
    expect(await failure(streamQuery(options(session), collect))).toMatchObject({
      code: "internal",
      reason: "invalid_result",
    });
  });

  it("el error de quien guarda sale tal cual y el resultado se cierra", async () => {
    const { session, seen } = handMade({ batches: [[[1]]] });
    const broken = new Error("No hay espacio");
    await expect(
      streamQuery(options(session), async () => {
        throw broken;
      }),
    ).rejects.toBe(broken);
    expect(seen.closed).toBe(1);
  });

  it("guardar sin leer hasta el final no cuenta como guardado", async () => {
    const { session } = handMade({ batches: [[[1]], [[2]]] });
    const partial = streamQuery(options(session), async (stream) => {
      for await (const batch of stream.batches) return batch;
      return [];
    });
    expect(await failure(partial)).toEqual({ code: "internal", reason: "partial_read" });
  });
});

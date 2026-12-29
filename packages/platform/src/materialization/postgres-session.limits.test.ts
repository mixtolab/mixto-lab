/**
 * The store session does not go through the connector contract, so it checks its own limits. No
 * database needed: with an invalid limit it never touches the connection.
 */
import type { ClientBase } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createStoreSession } from "./postgres-session";

const LIMITS = { maxRows: 100, maxBatchRows: 10, timeoutMs: 1000 };

function session() {
  const query = vi.fn(async () => ({ rows: [], fields: [] }));
  const client = { query, on: () => {}, off: () => {} } as unknown as ClientBase;
  return { query, session: createStoreSession(client, "schema", () => {}) };
}

const call = () => ({ signal: new AbortController().signal });

describe("store session limits", () => {
  it.each([
    ["no limits", undefined],
    ["maxRows NaN", { ...LIMITS, maxRows: Number.NaN }],
    ["infinite maxRows", { ...LIMITS, maxRows: Number.POSITIVE_INFINITY }],
    ["maxBatchRows 0", { ...LIMITS, maxBatchRows: 0 }],
    ["negative timeoutMs", { ...LIMITS, timeoutMs: -1 }],
  ])("execute with %s fails without querying", async (_name, limits) => {
    const made = session();
    const request = { sql: "select 1", params: [], limits } as never;
    await expect(made.session.execute(request, call())).rejects.toMatchObject({ code: "internal" });
    expect(made.query).not.toHaveBeenCalled();
  });

  it.each([Number.NaN, 0, undefined])(
    "introspect with maxResources %s fails without querying",
    async (max) => {
      const made = session();
      await expect(
        made.session.introspect({ maxResources: max } as never, call()),
      ).rejects.toMatchObject({ code: "internal" });
      expect(made.query).not.toHaveBeenCalled();
    },
  );
});

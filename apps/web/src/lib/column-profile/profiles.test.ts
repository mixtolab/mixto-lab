import { describe, expect, it } from "vitest";
import type { ApiResult } from "@/lib/dataset-client";
import type { DatasetProfile, DatasetProfileInput } from "./profile";
import { createProfiles } from "./profiles";

type Answer = ApiResult<DatasetProfile>;
const ready = (rows = 1): Answer => ({
  ok: true,
  value: { kind: "ready", rows, columns: [], readAt: "2030-01-01T00:00:00.000Z" },
});
const refused = (reason: string): Answer => ({ ok: false, status: 409, code: "conflict", reason });

/** Each question waits until the test answers it. */
function room() {
  const asked: {
    id: string;
    input: DatasetProfileInput;
    signal: AbortSignal;
    answer: (value: Answer) => Promise<void>;
  }[] = [];
  const profiles = createProfiles(
    (id, input, signal) =>
      new Promise((resolve) => {
        asked.push({
          id,
          input,
          signal,
          answer: async (value) => {
            resolve(value);
            await new Promise((done) => setTimeout(done, 0));
          },
        });
      }),
  );
  const kindOf = (id: string) => profiles.found().get(id)?.state.kind;
  return { asked, profiles, kindOf, ids: () => asked.map((one) => one.id) };
}

describe("what the tables in sight bring", () => {
  it("asks for two at a time, in order, and once each", async () => {
    const { asked, profiles, ids, kindOf } = room();
    profiles.want("list", ["a", "b", "c"]);
    expect(ids()).toEqual(["a", "b"]);
    await asked[0]?.answer(ready());
    expect(ids()).toEqual(["a", "b", "c"]);
    profiles.want("list", ["c", "b", "a"]);
    expect(ids()).toEqual(["a", "b", "c"]);
    expect([kindOf("a"), kindOf("b")]).toEqual(["ready", "loading"]);
  });

  it("leaves what is no longer in sight, and asks again when it comes back", async () => {
    const { asked, profiles, ids, kindOf } = room();
    profiles.want("list", ["a", "b"]);
    profiles.want("list", ["b"]);
    expect(asked[0]?.signal.aborted).toBe(true);
    expect(kindOf("a")).toBeUndefined();
    // What it answers after that is of nobody.
    await asked[0]?.answer(ready());
    expect(kindOf("a")).toBeUndefined();
    profiles.want("list", ["a", "b"]);
    expect(ids()).toEqual(["a", "b", "a"]);
  });

  it("goes on with what another part of the screen still has in sight", () => {
    const { asked, profiles, ids } = room();
    profiles.want("list", ["a"]);
    profiles.want("map", ["a", "b"]);
    profiles.want("list", []);
    expect(asked[0]?.signal.aborted).toBe(false);
    expect(ids()).toEqual(["a", "b"]);
    profiles.want("map", []);
    expect(asked.map((one) => one.signal.aborted)).toEqual([true, true]);
  });

  it("does not ask again on its own for what costs, is large or failed", async () => {
    const { asked, profiles, ids, kindOf } = room();
    profiles.want("list", ["a", "b"]);
    await asked[0]?.answer(refused("nothing_kept"));
    await asked[1]?.answer({ ok: true, value: { kind: "large" } });
    profiles.want("list", ["b"]);
    profiles.want("list", ["a", "b"]);
    expect(ids()).toEqual(["a", "b"]);
    expect([kindOf("a"), kindOf("b")]).toEqual(["unkept", "large"]);
    profiles.readNow("a");
    expect(asked[2]?.input).toEqual({ asked: true, again: true });
    // What the person asked for goes on although they look elsewhere.
    profiles.want("list", []);
    expect(asked[2]?.signal.aborted).toBe(false);
    await asked[2]?.answer(refused("other"));
    expect(kindOf("a")).toBe("failed");
  });

  it("asks to confirm a large reading, and says what was accepted", async () => {
    const { asked, profiles, kindOf } = room();
    const confirm = { estimatedBytesRead: 900, confirmReadBytes: 100, withheld: false };
    profiles.readNow("a");
    await asked[0]?.answer({ ...refused("read_confirmation_required"), confirm } as Answer);
    expect(kindOf("a")).toBe("confirm");
    profiles.readNow("a", { bytesRead: 900 });
    expect(asked[1]?.input.confirmRead).toEqual({ bytesRead: 900 });
    await asked[1]?.answer(ready(5));
    profiles.readNow("a");
    await asked[2]?.answer({ ...refused("read_confirmation_required"), confirm } as Answer);
    // Saying no leaves what was known.
    profiles.forget("a");
    expect(profiles.found().get("a")).toMatchObject({
      state: { kind: "ready" },
      profile: { rows: 5 },
    });
  });

  it("keeps in sight what was known while it is read again", async () => {
    const { asked, profiles, ids } = room();
    profiles.want("list", ["a"]);
    await asked[0]?.answer(ready(5));
    profiles.renew();
    expect(ids()).toEqual(["a", "a"]);
    expect(profiles.found().get("a")).toMatchObject({
      state: { kind: "loading" },
      profile: { rows: 5 },
    });
    await asked[1]?.answer(ready(6));
    expect(profiles.found().get("a")?.profile?.rows).toBe(6);
  });

  it("leaves nothing halfway when it stops, and can start again", () => {
    const { asked, profiles, ids, kindOf } = room();
    profiles.want("list", ["a"]);
    profiles.stop();
    expect(asked[0]?.signal.aborted).toBe(true);
    expect(kindOf("a")).toBeUndefined();
    profiles.want("list", ["a"]);
    expect(ids()).toEqual(["a", "a"]);
  });
});

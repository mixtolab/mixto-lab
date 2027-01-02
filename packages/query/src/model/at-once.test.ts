import { describe, expect, it } from "vitest";
import { atOnce } from "./at-once";

const after = <T>(ms: number, give: () => T) =>
  new Promise<T>((done, fail) =>
    setTimeout(() => {
      try {
        done(give());
      } catch (error) {
        fail(error);
      }
    }, ms),
  );
const fails = (reason: string) => () => {
  throw new Error(reason);
};

describe("what does not depend on each other is asked at once (ADR 0437)", () => {
  it("starts them all before any answers, and gives them in their order", async () => {
    const started: string[] = [];
    const ask = (name: string, ms: number) => () => {
      started.push(name);
      return after(ms, () => `${name}, with ${started.length} started`);
    };
    expect(await atOnce([ask("slow", 20), ask("quick", 1), ask("other", 5)])).toEqual([
      "slow, with 3 started",
      "quick, with 3 started",
      "other, with 3 started",
    ]);
  });

  it("fails with the first in order, once nothing is left running", async () => {
    let running = 1;
    const asks = [
      () => after(10, fails("the first in order")),
      () => after(1, fails("the first to arrive")),
      () =>
        after(20, () => {
          running -= 1;
        }),
    ];
    await expect(atOnce<unknown>(asks)).rejects.toThrow("the first in order");
    expect(running).toBe(0);
  });

  it("one that fails before asking fails like the rest", async () => {
    await expect(atOnce([fails("without asking")])).rejects.toThrow("without asking");
    expect(await atOnce([])).toEqual([]);
  });
});

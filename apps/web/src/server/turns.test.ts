import { describe, expect, it } from "vitest";
import { sharedAsks, turnsOf } from "./turns";

const after = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

describe("the turns of what is asked at once (ADR 0437)", () => {
  it("never runs more than the cap, in the order they asked", async () => {
    const turns = turnsOf(3);
    const started: number[] = [];
    let running = 0;
    let most = 0;
    await Promise.all(
      Array.from({ length: 12 }, (_, at) =>
        turns(async () => {
          started.push(at);
          running += 1;
          most = Math.max(most, running);
          await after(at % 3);
          running -= 1;
        }),
      ),
    );
    expect(most).toBe(3);
    expect(started).toEqual(Array.from({ length: 12 }, (_, at) => at));
  });

  it("gives back the turn of one that fails", async () => {
    const turns = turnsOf(1);
    await expect(turns(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(await turns(async () => "next")).toBe("next");
  });

  it("lets one through even without a cap that makes sense", async () => {
    expect(await turnsOf(0)(async () => 1)).toBe(1);
  });
});

describe("what is asked for twice at the same time (ADR 0481)", () => {
  it("is asked for once, and again once it is answered", async () => {
    const shared = sharedAsks();
    let asked = 0;
    const ask = async () => {
      await after(1);
      asked += 1;
      return asked;
    };
    expect(await Promise.all([shared("a", ask), shared("a", ask)])).toEqual([1, 1]);
    expect(await Promise.all([shared("a", ask), shared("b", ask)])).toEqual([2, 3]);
  });

  it("fails for all who asked, and is not kept", async () => {
    const shared = sharedAsks();
    const fails = () => Promise.reject(new Error("no"));
    const both = await Promise.allSettled([shared("a", fails), shared("a", fails)]);
    expect(both.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    expect(await shared("a", async () => "yes")).toBe("yes");
  });
});

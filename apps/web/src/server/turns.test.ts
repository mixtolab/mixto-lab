import { describe, expect, it } from "vitest";
import { turnsOf } from "./turns";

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

import { describe, expect, it } from "vitest";
import { oneAtATime } from "./one-at-a-time";

describe("one at a time per key", () => {
  it("the same key never runs twice at once, and another key does not wait", async () => {
    let running = 0;
    let most = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const work = async () => {
      running += 1;
      most = Math.max(most, running);
      await held;
      running -= 1;
    };
    const same = Array.from({ length: 20 }, () => oneAtATime("a", work));
    let other = false;
    await oneAtATime("b", async () => {
      other = true;
    });
    expect(other).toBe(true);
    release();
    await Promise.all(same);
    expect(most).toBe(1);
  });

  it("a failure does not leave the key stuck", async () => {
    await expect(
      oneAtATime("c", async () => {
        throw new Error("failure");
      }),
    ).rejects.toThrow("failure");
    expect(await oneAtATime("c", async () => "next")).toBe("next");
  });
});

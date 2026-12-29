import { describe, expect, it, vi } from "vitest";
import { deadlineOf, untilCut } from "./read-deadline";

describe("the deadline of a read", () => {
  it("expires with a timeout source error and stops waiting for the connector", async () => {
    let fire = () => {};
    const { signal } = deadlineOf(undefined, 1000, (_ms, cut) => {
      fire = cut;
      return () => {};
    });
    const never = untilCut(
      signal,
      () => new Promise<string>(() => {}),
      () => {},
    );
    fire();
    await expect(never).rejects.toMatchObject({ errorClass: "timeout" });
  });

  it("whatever arrives after the cut is released", async () => {
    let answer = (_value: string) => {};
    const late = vi.fn();
    const stop = new AbortController();
    const work = untilCut(
      stop.signal,
      () => new Promise<string>((resolve) => (answer = resolve)),
      late,
    );
    stop.abort(new Error("cut"));
    await expect(work).rejects.toThrow("cut");
    answer("late");
    await vi.waitFor(() => expect(late).toHaveBeenCalledWith("late"));
  });
});

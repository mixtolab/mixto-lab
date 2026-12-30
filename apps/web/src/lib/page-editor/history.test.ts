/** Undoing and redoing in the page editor (ADR 0329). */
import { describe, expect, it } from "vitest";
import { type EditHistory, NO_HISTORY, record, redo, TYPING_PAUSE_MS, undo } from "./history";

/** Writes each text after the other, all about the same or each about its own. */
function written(texts: readonly string[], about: string | null, everyMs = 10): EditHistory {
  return texts
    .slice(0, -1)
    .reduce((history, text, i) => record(history, text, about, i * everyMs), NO_HISTORY);
}

describe("the history of the editor", () => {
  it("goes back and forth through each change", () => {
    const history = written(["a", "b", "c"], null);
    const first = undo(history, "c");
    expect(first?.text).toBe("b");
    const second = undo(first?.history ?? NO_HISTORY, "b");
    expect(second?.text).toBe("a");
    expect(undo(second?.history ?? NO_HISTORY, "a")).toBeNull();
    const again = redo(second?.history ?? NO_HISTORY, "a");
    expect(again?.text).toBe("b");
    expect(redo(again?.history ?? NO_HISTORY, "b")?.text).toBe("c");
  });

  it("what is typed in a row in one field is a single step", () => {
    expect(written(["", "S", "Sa", "Sal"], "chart:title").past).toEqual([""]);
    // With a pause, what follows is another one.
    expect(written(["", "S", "Sa"], "chart:title", TYPING_PAUSE_MS).past).toEqual(["", "S"]);
    // And another field too, however fast it comes.
    const other = record(written(["", "S"], "chart:title"), "S", "chart:names:0", 20);
    expect(other.past).toEqual(["", "S"]);
  });

  it("changing something after undoing forgets what was undone", () => {
    const back = undo(written(["a", "b"], null), "b");
    const next = record(back?.history ?? NO_HISTORY, "a", null, 0);
    expect(next.future).toEqual([]);
    expect(redo(next, "c")).toBeNull();
  });

  it("after undoing, typing in the same field is a new step", () => {
    const back = undo(written(["", "S"], "chart:title"), "S");
    expect(record(back?.history ?? NO_HISTORY, "", "chart:title", 20).past).toEqual([""]);
  });

  it("does not grow without end, and always keeps the last step", () => {
    const many = written(
      Array.from({ length: 250 }, (_, i) => String(i)),
      null,
    );
    expect(many.past).toHaveLength(100);
    expect(many.past.at(-1)).toBe("248");
    const huge = "x".repeat(15_000_000);
    const heavy = record(record(NO_HISTORY, huge, null, 0), `${huge}!`, null, 0);
    expect(heavy.past).toHaveLength(1);
    expect(heavy.past[0]?.endsWith("!")).toBe(true);
  });
});

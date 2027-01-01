import { describe, expect, it } from "vitest";
import { pageOpenNote } from "./page-open";

function open(visible = true) {
  const sent: (number | null)[] = [];
  let clock = 1_000;
  const note = pageOpenNote({ visible, now: () => clock, send: (ms) => sent.push(ms) });
  return { note, sent, pass: (ms: number) => (clock += ms) };
}

describe("noting an opening", () => {
  it("says it once, with what its data took", () => {
    const { note, sent, pass } = open();
    pass(840.4);
    note.ready(true);
    note.ready(true);
    note.visible(false);
    note.leave();
    expect(sent).toEqual([840]);
  });

  it("a page with nothing to wait for has no time", () => {
    const { note, sent } = open();
    note.ready(false);
    expect(sent).toEqual([null]);
  });

  it("also counts for whoever leaves before the data arrive", () => {
    for (const go of ["leave", "hide"] as const) {
      const { note, sent, pass } = open();
      pass(300);
      if (go === "leave") note.leave();
      else note.visible(false);
      note.ready(true);
      expect(sent).toEqual([null]);
    }
  });

  it("a tab opened behind counts when it is looked at, without a time", () => {
    const { note, sent } = open(false);
    note.ready(true);
    expect(sent).toEqual([]);
    note.visible(true);
    expect(sent).toEqual([null]);
  });

  it("a tab opened behind and closed without looking is not an opening", () => {
    const { note, sent } = open(false);
    note.ready(true);
    note.leave();
    expect(sent).toEqual([]);
  });
});

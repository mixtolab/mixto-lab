/** The page drawn while it is written (ADR 0329): what is asked for, in which order and what stays. */
import { describe, expect, it } from "vitest";
import type { ViewPage, ViewWidget } from "@/lib/viewer/model";
import type { PageApiResult } from "./client";
import { createLiveViewer, keepUnchanged } from "./live-view";

const box = { x: 0, y: 0, w: 12, h: 4 };
const widget = (id: string, patch: Partial<ViewWidget> = {}): ViewWidget => ({
  id,
  type: "line-chart",
  title: id,
  layout: { phone: box, tablet: box, desktop: box },
  parent: null,
  areas: null,
  hasData: true,
  status: "ready",
  frame: "card",
  options: { names: ["One"] },
  uses: [],
  interactions: [],
  ...patch,
});
const page = (widgets: readonly ViewWidget[], title = "Page"): ViewPage => ({
  id: "p",
  versionId: "p",
  title,
  description: null,
  maxWidth: "full",
  widgets,
  variables: [],
  rejected: [],
  unknownVariables: false,
});

/** Lets the promises that are already resolved run: it waits for no time. */
const settle = () => new Promise((resolve) => setImmediate(resolve));
type Answer = PageApiResult<{ readonly view: ViewPage | null }>;
const refused = (code: string | null): Answer => ({
  ok: false,
  aborted: false,
  code,
  reason: null,
  details: {},
});

function live() {
  const calls: { title: unknown; signal: AbortSignal; answer: (answer: Answer) => void }[] = [];
  const seen: string[] = [];
  const viewer = createLiveViewer({
    draw: ({ document }, signal) =>
      new Promise((answer) => {
        calls.push({ title: document.title, signal, answer });
      }),
    onView: ({ view }) => seen.push(view.title),
    onProblem: (problem) => seen.push(problem),
  });
  const write = (title: string) => viewer.ask({ document: { title }, search: "" });
  const answer = async (i: number, given?: Answer) => {
    const call = calls[i];
    call?.answer(given ?? { ok: true, value: { view: page([], String(call.title)) } });
    await settle();
  };
  return { viewer, calls, seen, write, answer, asked: () => calls.map((c) => c.title) };
}

describe("drawing what is written", () => {
  it("asks for one at a time and, behind it, only for the last thing written", async () => {
    const { write, answer, asked, seen } = live();
    for (const title of ["S", "Sa", "Sal", "Sale"]) write(title);
    expect(asked()).toEqual(["S"]);
    await answer(0);
    expect(asked()).toEqual(["S", "Sale"]);
    await answer(1);
    expect(seen).toEqual(["S", "Sale"]);
    write("Sales");
    expect(asked()).toEqual(["S", "Sale", "Sales"]);
  });

  it("says why it could not, and goes on with what was written after", async () => {
    const { write, answer, seen } = live();
    write("a");
    write("b");
    await answer(0, refused("validation_failed"));
    await answer(1, refused("forbidden"));
    write("c");
    await answer(2, refused(null));
    write("d");
    await answer(3, { ok: true, value: { view: null } });
    expect(seen).toEqual(["invalid", "forbidden", "failed", "invalid"]);
  });

  it("on going back to what is saved, nothing of what was asked for arrives", async () => {
    const { viewer, write, answer, calls, seen, asked } = live();
    write("a");
    write("b");
    viewer.cancel();
    expect(calls[0]?.signal.aborted).toBe(true);
    await answer(0);
    expect(asked()).toEqual(["a"]);
    expect(seen).toEqual([]);
    // And it can be written again.
    write("c");
    await answer(1);
    expect(seen).toEqual(["c"]);
  });
});

describe("what did not change", () => {
  it("is the same object, so it is not drawn again", () => {
    const before = page([widget("a"), widget("b")]);
    const next = keepUnchanged(before, page([widget("a", { title: "New" }), widget("b")]));
    expect(next.widgets[0]).not.toBe(before.widgets[0]);
    expect(next.widgets[0]?.title).toBe("New");
    expect(next.widgets[1]).toBe(before.widgets[1]);
    expect(next.variables).toBe(before.variables);
  });

  it("with nothing new, the list is the same one; with one less, it is not", () => {
    const before = page([widget("a"), widget("b")]);
    expect(keepUnchanged(before, page([widget("a"), widget("b")])).widgets).toBe(before.widgets);
    expect(keepUnchanged(before, page([widget("a")])).widgets).toEqual([before.widgets[0]]);
    expect(
      keepUnchanged(before, page([widget("b"), widget("a")])).widgets.map((w) => w.id),
    ).toEqual(["b", "a"]);
  });
});

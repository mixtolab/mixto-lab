/** Undoing and redoing in the page editor, with the operations of a page (ADR 0257, ADR 0329). */
import { applyPageChange, pageDocument } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { parseDocument, sameDocument, writeDocument } from "./document";
import { setOption, setTitle } from "./edit-widget";
import {
  canRedo,
  canUndo,
  change,
  type Edited,
  type HistoryStep,
  pageOf,
  redo,
  sameWritten,
  startEditing,
  TYPING_PAUSE_MS,
  undo,
} from "./history";
import type { DocumentObject } from "./model";

const widget = (id: string, y: number) => {
  const box = { x: 0, y, w: 6, h: 4 };
  return {
    id,
    type: "line-chart",
    typeVersion: 5,
    title: `Chart ${id}`,
    layout: { phone: box, tablet: box, desktop: box },
    options: { showLegend: true, area: "none" },
  };
};
const DOCUMENT: DocumentObject = {
  schemaVersion: pageDocument.currentVersion,
  title: "Weather",
  datasets: {},
  models: {},
  measures: {},
  variables: {},
  widgets: [widget("a", 0), widget("b", 4)],
};
const SAVED = writeDocument(DOCUMENT);

/** Each change after the other, all about the same or each about its own. */
function doing(
  changes: readonly ((document: DocumentObject) => DocumentObject)[],
  about: string | null = null,
  everyMs = 10,
): Edited {
  return changes.reduce((now, make, i) => {
    const document = parseDocument(now.written.text);
    if (document === null) throw new Error("It is not JSON");
    return change(now, writeDocument(make(document)), about, i * everyMs);
  }, startEditing(SAVED));
}
const title = (text: string) => (document: DocumentObject) => setTitle(document, "a", text);
const legend = (on: boolean) => (document: DocumentObject) =>
  setOption(document, "a", "showLegend", on, null);

const must = (now: Edited | null): Edited => {
  if (now === null) throw new Error("There is nothing to do");
  return now;
};
const titleOf = ({ written }: Edited) => pageOf(written)?.widgets[0]?.title;
const operationsOf = (step: HistoryStep | undefined) =>
  step?.kind === "change" ? step.change.operations : step?.kind;
/** What can be undone, with the last change already ended. */
const stepsOf = (now: Edited) => change(now, `${now.written.text}\n`, null, 1e9).history.past;

describe("the history of the editor", () => {
  it("keeps the inverse of what was changed, and not the document", () => {
    const now = doing([title("Rain"), legend(false)]);
    expect(stepsOf(now).map(operationsOf)).toEqual([
      [{ op: "widget.set", id: "a", path: "/title", value: "Chart a" }],
      [{ op: "widget.set", id: "a", path: "/options/showLegend", value: true }],
    ]);
    // Redoing is the inverse of the inverse.
    const back = must(undo(now));
    expect(operationsOf(back.history.future[0])).toEqual([
      { op: "widget.set", id: "a", path: "/options/showLegend", value: false },
    ]);
  });

  it("undoing leaves what someone else changed in another part", () => {
    const now = doing([title("Rain")]);
    const step = stepsOf(now).at(-1);
    const mine = pageOf(now.written);
    if (step?.kind !== "change" || mine === null) throw new Error("No operations");
    // The page someone else left, on top of this change: another title, and another widget.
    const theirs = applyPageChange(mine, {
      operations: [
        { op: "page.set", path: "/title", value: "Weather of the north" },
        { op: "widget.set", id: "b", path: "/title", value: "Wind" },
      ],
    });
    const undone = theirs.ok ? applyPageChange(theirs.page, step.change) : theirs;
    const page = undone.ok ? undone.page : null;
    expect(page?.title).toBe("Weather of the north");
    expect(page?.widgets.map((each) => each.title)).toEqual(["Chart a", "Wind"]);
  });

  it("goes back and forth through each change, up to the saved page", () => {
    const now = doing([title("Rain"), title("Snow"), legend(false)]);
    const one = must(undo(now));
    const two = must(undo(one));
    const three = must(undo(two));
    expect([one, two, three].map(titleOf)).toEqual(["Snow", "Rain", "Chart a"]);
    expect(undo(three)).toBeNull();
    expect([now, two, three].map(canUndo)).toEqual([true, true, false]);
    expect([now, two, three].map(canRedo)).toEqual([false, true, true]);
    expect(sameWritten(three.written, startEditing(SAVED).written)).toBe(true);
    const again = must(redo(must(redo(must(redo(three))))));
    expect(sameWritten(again.written, now.written)).toBe(true);
    expect(redo(again)).toBeNull();
  });

  it("an option taken out and put back is the saved page, in whatever order it is left", () => {
    // The factory value is not written: undoing puts it back at the end.
    const without = (document: DocumentObject) =>
      setOption(document, "a", "showLegend", true, true);
    const back = must(undo(doing([without])));
    expect(back.written.text).not.toBe(SAVED);
    expect(sameWritten(back.written, startEditing(SAVED).written)).toBe(true);
    expect(sameDocument(back.written.text, SAVED)).toBe(true);
  });

  it("what is typed in a row in one field is a single step", () => {
    const typed = [title("S"), title("Sn"), title("Snow")];
    const now = doing(typed, "a:title");
    expect(stepsOf(now)).toHaveLength(1);
    expect(titleOf(must(undo(now)))).toBe("Chart a");
    // With a pause, what follows is another one.
    expect(stepsOf(doing(typed, "a:title", TYPING_PAUSE_MS))).toHaveLength(3);
    // And another field too, however fast it comes.
    const document = parseDocument(now.written.text) ?? {};
    const other = change(now, writeDocument(legend(false)(document)), "a:showLegend", 21);
    expect(stepsOf(other)).toHaveLength(2);
  });

  it("what is typed and erased leaves nothing to undo", () => {
    const before = doing([legend(false)]);
    const document = parseDocument(before.written.text) ?? {};
    const typed = change(before, writeDocument(title("Chart a!")(document)), "a:title", 50);
    const erased = change(typed, before.written.text, "a:title", 60);
    expect(stepsOf(erased)).toEqual(stepsOf(before));
    const untouched = change(startEditing(SAVED), `${SAVED}\n`, "code", 0);
    expect([untouched, erased].map(canUndo)).toEqual([false, true]);
    // And going on typing is the same step still.
    const more = change(erased, writeDocument(title("Rain")(document)), "a:title", 70);
    expect(stepsOf(more)).toHaveLength(2);
    expect(titleOf(must(undo(more)))).toBe("Chart a");
  });

  it("changing something after undoing forgets what was undone, and writing spaces does not", () => {
    const back = must(undo(doing([title("Rain")])));
    const spaced = change(back, `${back.written.text}\n`, "code", 20);
    expect(titleOf(must(redo(spaced)))).toBe("Rain");
    const next = change(back, writeDocument(legend(false)(DOCUMENT)), null, 20);
    expect(redo(next)).toBeNull();
  });

  it("after undoing, typing in the same field is a new step", () => {
    const back = must(undo(doing([title("Rain")], "a:title")));
    const next = change(back, writeDocument(title("Snow")(DOCUMENT)), "a:title", 20);
    expect(titleOf(must(undo(next)))).toBe("Chart a");
  });

  it("does not grow without end, and always keeps the last step", () => {
    const many = doing(Array.from({ length: 130 }, (_, i) => title(`Rain ${i}`)));
    expect(stepsOf(many)).toHaveLength(100);
    expect(titleOf(must(undo(many)))).toBe("Rain 128");
    const huge = "x".repeat(15_000_000);
    const heavy = change(change(startEditing(huge), `${huge}!`, null, 0), `${huge}?`, null, 0);
    expect(stepsOf(heavy)).toHaveLength(1);
    expect(must(undo(heavy)).written.text.endsWith("!")).toBe(true);
  });
});

describe("what is being written in the code", () => {
  const broken = SAVED.slice(0, -1);

  it("is one operation if it starts and ends in a page, whatever it was in between", () => {
    const next = writeDocument(title("Rain")(DOCUMENT));
    const now = change(change(startEditing(SAVED), broken, "code", 0), next, "code", 10);
    expect(stepsOf(now).map(operationsOf)).toEqual([
      [{ op: "widget.set", id: "a", path: "/title", value: "Chart a" }],
    ]);
  });

  it("while it is not a page it goes back as text, and what was done before still can be undone", () => {
    const now = change(doing([title("Rain")]), broken, "code", 5000);
    expect(pageOf(now.written)).toBeNull();
    expect(stepsOf(now).map((step) => step.kind)).toEqual(["change", "text"]);
    const back = must(undo(now));
    expect(titleOf(back)).toBe("Rain");
    expect(titleOf(must(undo(back)))).toBe("Chart a");
    // What was half written is not lost.
    expect(must(redo(back)).written.text).toBe(broken);
  });

  it("a page that breaks a rule is not one yet either", () => {
    const twice = { ...DOCUMENT, widgets: [widget("a", 0), widget("a", 4)] };
    const now = change(startEditing(SAVED), writeDocument(twice), null, 0);
    expect(stepsOf(now).map((step) => step.kind)).toEqual(["text"]);
    expect(sameWritten(must(undo(now)).written, startEditing(SAVED).written)).toBe(true);
  });

  it("an earlier version of the format, pasted, says the same page as today's", () => {
    const { models: _models, measures: _measures, ...rest } = DOCUMENT;
    const earlier = change(
      startEditing(SAVED),
      JSON.stringify({ ...rest, schemaVersion: 1 }),
      null,
      0,
    );
    expect(canUndo(earlier)).toBe(false);
    const later = change(earlier, writeDocument(title("Rain")(DOCUMENT)), null, 5000);
    expect(sameWritten(must(undo(later)).written, earlier.written)).toBe(true);
  });

  it("a widget changed as a whole comes back as it was, and in its place", () => {
    const options = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`o${i}`, i]));
    const whole = (document: DocumentObject): DocumentObject => ({
      ...document,
      widgets: [{ ...widget("a", 0), options }, widget("b", 4)],
    });
    const back = must(undo(doing([whole])));
    expect(pageOf(back.written)?.widgets.map((each) => each.id)).toEqual(["a", "b"]);
    expect(sameWritten(back.written, startEditing(SAVED).written)).toBe(true);
  });
});

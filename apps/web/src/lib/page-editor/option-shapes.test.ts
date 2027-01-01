/** What an option of the panel asks for by itself (ADR 0396), and what it never touches. */
import { describe, expect, it } from "vitest";
import { setOption, widgetIn } from "./edit-widget";
import type { DocumentObject, EditorPanel, EditorWidgetType } from "./model";
import { withAsked } from "./option-shapes";

const name = { es: "Uno", en: "One" };
const control = (fallback: string) => ({ kind: "choice", fallback }) as const;
const TYPE = {
  type: "grid",
  version: 2,
  category: "relation",
  data: { slots: [], compare: false },
  panel: {
    series: [],
    sections: [{ label: name, options: [{ option: "ends", control: control("none") }] }],
    compare: [],
    code: [],
    asks: [
      {
        extra: "lines",
        slots: ["down", "value"],
        when: [{ option: "ends", is: ["all", "lines"] }],
        unless: ["sum", "max"],
      },
      {
        extra: "everything",
        slots: ["value"],
        when: [{ option: "ends", is: ["all"] }],
        unless: ["sum"],
      },
    ],
  } as unknown as EditorPanel,
} as unknown as EditorWidgetType;

const AVERAGE = { name: "wait_avg", agg: "avg", field: "wait" };
const grid = (shape: object, more: object = {}): DocumentObject => ({
  widgets: [
    { id: "other", type: "grid" },
    {
      id: "a",
      type: "grid",
      typeVersion: 2,
      options: { ends: "all" },
      data: {
        dataset: "visits",
        params: { period: { var: "period" } },
        shape,
        slots: { across: ["hour"], down: ["ward"], value: ["wait_avg"] },
        ...more,
      },
    },
  ],
});
const SHAPE = { groupBy: ["hour", "ward"], measures: [AVERAGE] };
const extraOf = (document: DocumentObject, id = "a") =>
  (widgetIn(document, id)?.data as { extra?: Record<string, unknown> } | undefined)?.extra;
const added = (document: DocumentObject) => withAsked(null, document, [TYPE]);
/** Another field in one of its places, wherever it is chosen from. */
const bound = (document: DocumentObject, shape: object, slots: object): DocumentObject => ({
  ...document,
  widgets: (document.widgets as { id: string; data?: { slots: object } }[]).map((one) =>
    one.id === "a"
      ? { ...one, data: { ...one.data, shape, slots: { ...one.data?.slots, ...slots } } }
      : one,
  ),
});
/** One change of the editor. */
const changed = (document: DocumentObject, change: (document: DocumentObject) => DocumentObject) =>
  withAsked(document, change(document), [TYPE]);
const ends = (value: string) => (document: DocumentObject) =>
  setOption(document, "a", "ends", value, "none");

describe("the shapes an option asks for", () => {
  it("are the same figures, gathered by fewer of the dimensions", () => {
    const document = grid({ ...SHAPE, filters: [{ field: "ward", op: "not_null" }] });
    expect(extraOf(added(document))).toEqual({
      lines: {
        shape: {
          filters: [{ field: "ward", op: "not_null" }],
          groupBy: ["ward"],
          measures: [AVERAGE],
        },
        slots: { down: ["ward"], value: ["wait_avg"] },
      },
      everything: {
        shape: { filters: [{ field: "ward", op: "not_null" }], measures: [AVERAGE] },
        slots: { value: ["wait_avg"] },
      },
    });
    // The one it receives stays as it was.
    expect(extraOf(document)).toBeUndefined();
  });

  it("are not asked for when the type works them out, by each calculation", () => {
    const sum = { ...SHAPE, measures: [{ ...AVERAGE, agg: "sum" }] };
    expect(added(grid(sum))).toEqual(grid(sum));
    const max = { ...SHAPE, measures: [{ ...AVERAGE, agg: "max" }] };
    expect(Object.keys(extraOf(added(grid(max))) ?? {})).toEqual(["everything"]);
  });

  it("come and go with their option, and follow the field", () => {
    const none = changed(added(grid(SHAPE)), ends("none"));
    expect(extraOf(none)).toBeUndefined();
    expect(Object.keys(extraOf(changed(none, ends("lines"))) ?? {})).toEqual(["lines"]);
    const other = changed(added(grid(SHAPE)), (document) =>
      bound(document, { ...SHAPE, groupBy: ["hour", "doctor"] }, { down: ["doctor"] }),
    );
    expect(extraOf(other)?.lines).toMatchObject({
      shape: { groupBy: ["doctor"] },
      slots: { down: ["doctor"] },
    });
    const summed = changed(other, (document) =>
      bound(
        document,
        {
          groupBy: ["hour", "doctor"],
          measures: [{ name: "wait_sum", agg: "sum", field: "wait" }],
        },
        { value: ["wait_sum"] },
      ),
    );
    expect(extraOf(summed)).toBeUndefined();
  });

  it("keep the level the dates are cut by", () => {
    const level = { field: "ward", level: "month" };
    const document = grid({ ...SHAPE, groupBy: ["hour", level] });
    expect(extraOf(added(document))?.lines).toMatchObject({ shape: { groupBy: [level] } });
  });

  it("bring what a calculated figure is made of, if it means the same with fewer groups", () => {
    const parts = [
      { name: "came", agg: "sum", field: "came" },
      { name: "listed", agg: "sum", field: "listed" },
      { name: "apart", agg: "sum", field: "apart" },
    ];
    const ratio = { name: "wait_avg", op: "ratio", numerator: "came", denominator: "listed" };
    const made = extraOf(added(grid({ ...SHAPE, measures: parts, calculated: [ratio] })));
    expect(made?.everything).toEqual({
      shape: { measures: parts.slice(0, 2), calculated: [ratio] },
      slots: { value: ["wait_avg"] },
    });
    for (const calculated of [
      // The share of a whole row is not that of its cells.
      { name: "wait_avg", op: "share", field: "came" },
      // It names the dimension that is not there any more.
      { name: "wait_avg", op: "formula", formula: { kind: "column", name: "hour" } },
    ]) {
      const document = grid({ ...SHAPE, measures: parts, calculated: [calculated] });
      expect(extraOf(added(document))).toBeUndefined();
    }
  });

  it("do not touch one that somebody wrote", () => {
    const own = {
      shape: { groupBy: ["ward"], measures: [AVERAGE], limit: { count: 3, rest: false } },
    };
    const document = grid(SHAPE, { extra: { lines: own, apart: own } });
    expect(extraOf(changed(document, ends("lines")))).toEqual({ lines: own, apart: own });
    expect(extraOf(changed(document, ends("none")))).toEqual({ lines: own, apart: own });
  });

  it("are only looked at where something changed, wherever it was changed from", () => {
    const quiet = grid(SHAPE);
    // Nobody has touched this one: opening the page and changing another widget writes nothing in it.
    const touched = { ...quiet, widgets: [{ id: "other", type: "grid", title: "New" }] };
    const rest = (quiet.widgets as object[]).slice(1);
    const next = { ...touched, widgets: [...touched.widgets, ...rest] };
    expect(withAsked(quiet, next, [TYPE])).toBe(next);
    // And one change may be of several at once.
    const two = (document: DocumentObject) => ({
      ...document,
      widgets: [
        ...(document.widgets as object[]),
        { ...(widgetIn(document, "a") as object), id: "b" },
      ],
    });
    const both = withAsked(quiet, two(ends("lines")(quiet)), [TYPE]);
    for (const id of ["a", "b"]) {
      expect(Object.keys(extraOf(both, id) ?? {}), id).toEqual(["lines"]);
    }
  });

  it("are not asked for in one of an earlier version, which would not take them", () => {
    const before = grid(SHAPE);
    const [other, one] = before.widgets as object[];
    const document = { ...before, widgets: [other, { ...one, typeVersion: 1 }] };
    expect(added(document)).toBe(document);
  });

  it("leave alone rows that come as they are, and what has no data of its own", () => {
    const raw = { ...grid({}), widgets: grid({}).widgets };
    expect(added(raw)).toEqual(raw);
    const model: DocumentObject = {
      widgets: [{ id: "a", type: "grid", options: { ends: "all" }, modelData: { slots: {} } }],
    };
    expect(added(model)).toBe(model);
    const plain = { ...TYPE, panel: null } as EditorWidgetType;
    const document = grid(SHAPE);
    expect(withAsked(null, document, [plain])).toBe(document);
  });
});

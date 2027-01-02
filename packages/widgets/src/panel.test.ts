/** What is configured on screen (ADR 0329): each option with the control its schema asks for. */
import { PAGE_NAME_PATTERN } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  conditionHolds,
  isFilled,
  optionFieldRef,
  optionPaths,
  type PanelSeries,
  panelControl,
  panelMisfits,
  placedControl,
  seriesLists,
  type WidgetPanel,
} from "./index";

const options = z.toJSONSchema(
  z.strictObject({
    legend: z.boolean().default(true),
    fill: z.enum(["none", "soft"]).default("none"),
    decimals: z.number().int().min(0).max(10).nullable().default(null),
    goal: z.number().nullable().default(null),
    note: z.string().max(80).default(""),
    names: z.array(z.string().max(60)).max(6).default([]),
    strokes: z
      .array(z.enum(["solid", "gray"]))
      .max(6)
      .default([]),
    goals: z
      .array(
        z.strictObject({
          label: z.string().max(40).default(""),
          kind: z.enum(["value", "average"]).default("value"),
          value: z.number(),
        }),
      )
      .max(6)
      .default([]),
    source: optionFieldRef().nullable().default(null),
  }),
  { io: "input", target: "draft-2020-12" },
);
const label = { es: "Uno", en: "One" };
const slots = { axis: {}, values: {}, projection: {} };
const extra = { byAxis: { axis: {}, values: {} }, apart: { other: {} } };

const lines: PanelSeries = {
  slot: "values",
  name: label,
  add: label,
  remove: label,
  options: ["names", "strokes"],
  paired: ["projection"],
};
const panel: WidgetPanel = {
  series: lines,
  sections: [{ label, options: ["fill", "decimals", "note", "goals", "goal"] }],
  labels: { names: label },
  add: { goals: label },
  when: { "goals.*.value": { option: "goals.*.kind", is: "value" } },
};
const misfits = (patch: Partial<WidgetPanel>, elsewhere = ["legend", "source"]) =>
  panelMisfits(
    { ...panel, ...patch },
    { slots, extra, options, paths: new Set(optionPaths(options)), compares: false, elsewhere },
  ).map(({ path, kind }) => `${kind} ${path.join("/")}`);

describe("the control of an option", () => {
  it("comes from its schema", () => {
    expect(panelControl(options, "legend")).toEqual({
      kind: "boolean",
      required: false,
      fallback: true,
    });
    expect(panelControl(options, "fill")).toMatchObject({ kind: "choice", fallback: "none" });
    expect(panelControl(options, "decimals")).toEqual({
      kind: "number",
      required: false,
      integer: true,
      minimum: 0,
      maximum: 10,
      nullable: true,
      fallback: null,
    });
    expect(panelControl(options, "goal")).toMatchObject({ kind: "number", nullable: true });
    expect(panelControl(options, "note")).toMatchObject({ kind: "text", maximum: 80 });
    expect(panelControl(options, "names")).toMatchObject({
      kind: "values",
      maximum: 6,
      item: { kind: "text" },
    });
  });

  it("of a number says the one it has to be over, which cannot be written", () => {
    const written = z.toJSONSchema(z.strictObject({ whole: z.number().positive().default(1) }), {
      io: "input",
      target: "draft-2020-12",
    });
    expect(panelControl(written, "whole")).toMatchObject({ minimum: null, above: 0 });
    expect(panelControl(options, "goal")).not.toHaveProperty("above");
  });

  it("is a box for a text or none, when leaving it out gives none", () => {
    const written = z.toJSONSchema(
      z.strictObject({
        under: z.string().max(40).nullable().default(null),
        named: z.string().nullable().default("Total"),
        asked: z.string().nullable(),
      }),
      { io: "input", target: "draft-2020-12" },
    );
    expect(panelControl(written, "under")).toEqual({
      kind: "text",
      required: false,
      maximum: 40,
      fallback: "",
    });
    // Elsewhere an empty box could not say «none» apart from an empty text.
    expect(panelControl(written, "named")).toBeNull();
    expect(panelControl(written, "asked")).toBeNull();
  });

  it("is a list that may be left without choosing, when leaving it out gives none", () => {
    const icon = z.enum(["sun", "snow"]);
    const written = z.toJSONSchema(
      z.strictObject({
        icon: icon.nullable().default(null),
        named: icon.nullable().default("sun"),
        asked: icon.nullable(),
        looks: z.array(z.strictObject({ value: z.string(), icon: icon.nullable().default(null) })),
      }),
      { io: "input", target: "draft-2020-12" },
    );
    const chosen = {
      kind: "choice",
      required: false,
      values: ["sun", "snow"],
      nullable: true,
      fallback: null,
    };
    expect(panelControl(written, "icon")).toEqual(chosen);
    // An item of a list can have it too: without this, the whole list had no control.
    expect(panelControl(written, "looks")).toMatchObject({
      kind: "items",
      fields: { icon: chosen },
    });
    expect(panelControl(written, "named")).toBeNull();
    expect(panelControl(written, "asked")).toBeNull();
  });

  it("of a list says which ones there are while nobody has touched it", () => {
    const written = z.toJSONSchema(
      z.strictObject({
        said: z
          .array(z.strictObject({ what: z.enum(["high", "low"]) }))
          .default([{ what: "low" }, { what: "high" }]),
      }),
      { io: "input", target: "draft-2020-12" },
    );
    expect(panelControl(written, "said")).toMatchObject({
      kind: "items",
      fallback: [{ what: "low" }, { what: "high" }],
    });
    expect(panelControl(options, "goals")).toMatchObject({ fallback: [] });
  });

  it("says which part of a list item has no value of its own", () => {
    const goals = panelControl(options, "goals");
    expect(goals?.kind === "items" && goals.fields.value).toMatchObject({
      kind: "number",
      required: true,
      minimum: null,
    });
    expect(goals?.kind === "items" && goals.fields.label).toMatchObject({ required: false });
  });

  it("does not ask for what identifies each one: the editor writes it (ADR 0436)", () => {
    const named = (key: object) =>
      z.toJSONSchema(
        z.strictObject({
          rooms: z.array(z.strictObject({ key, label: z.string().min(1).max(40) } as never)).max(9),
        }),
        { io: "input", target: "draft-2020-12" },
      );
    const control = panelControl(named(z.string().regex(PAGE_NAME_PATTERN)), "rooms");
    expect(control).toMatchObject({ kind: "items", identity: "key" });
    expect(control?.kind === "items" ? Object.keys(control.fields) : []).toEqual(["label"]);
    // One that may be left out, or with a form of its own, somebody has to write.
    const loose = z.string().regex(PAGE_NAME_PATTERN).default("a");
    expect(panelControl(named(loose), "rooms")).toBeNull();
    expect(panelControl(named(z.string().regex(/^#/)), "rooms")).toBeNull();
  });

  it("is none for what cannot be changed with one: a reference, or what does not exist", () => {
    expect(panelControl(options, "source")).toBeNull();
    expect(panelControl(options, "color")).toBeNull();
    expect(panelControl(null, "legend")).toBeNull();
  });
});

describe("a list that says which ones there are (ADR 0466)", () => {
  const offering = z.toJSONSchema(
    z.strictObject({
      offers: z
        .array(z.enum(["day", "week", "month"]))
        .min(1)
        .max(3)
        .default(["week", "day"]),
      names: z.array(z.string()).default([]),
      on: z.boolean().default(true),
    }),
    { io: "input", target: "draft-2020-12" },
  );
  const of = (options: readonly string[], picks: readonly string[]): WidgetPanel => ({
    sections: [{ label, options }],
    picks,
  });
  const wrong = (options: readonly string[], picks: readonly string[], elsewhere: string[]) =>
    panelMisfits(of(options, picks), {
      slots: {},
      extra: {},
      options: offering,
      paths: new Set(optionPaths(offering)),
      compares: false,
      elsewhere,
    }).map(({ path, kind }) => `${kind} ${path.join("/")}`);

  it("is one yes or no for each, in the order of its values and with the fewest it admits", () => {
    expect(placedControl(of(["offers"], ["offers"]), offering, "offers")).toEqual({
      kind: "set",
      values: ["day", "week", "month"],
      minimum: 1,
      maximum: 3,
      fallback: ["day", "week"],
    });
    // Without saying it, it goes by place with the fields of a slot.
    expect(placedControl(of([], []), offering, "offers")).toMatchObject({ kind: "values" });
  });

  it("goes in a section, and is a list of a few values", () => {
    expect(wrong(["offers"], ["offers"], ["names", "on"])).toEqual([]);
    expect(wrong(["offers"], [], ["names", "on"])).toEqual(["misfit sections/0/options/0"]);
    expect(wrong(["names", "on"], ["names", "on"], ["offers"])).toEqual([
      "misfit sections/0/options/0",
      "misfit sections/0/options/1",
    ]);
    expect(wrong([], ["offers"], ["offers", "names", "on"])).toEqual(["misfit picks/0"]);
  });
});

describe("the order of a list", () => {
  it("is offered only of one where each one has several values", () => {
    expect(misfits({ ordered: ["goals"] })).toEqual([]);
    expect(misfits({ ordered: ["goals", "names", "fill", "gone"] })).toEqual([
      "misfit ordered/1",
      "misfit ordered/2",
      "misfit ordered/3",
    ]);
  });
});

describe("a panel and its type", () => {
  it("fit when every option is in one place", () => {
    expect(misfits({})).toEqual([]);
  });

  it("do not fit with an option left out, repeated or without a control", () => {
    expect(misfits({}, ["source"])).toEqual(["missing sections/legend"]);
    expect(misfits({}, ["legend"])).toEqual(["missing sections/source"]);
    expect(misfits({}, ["legend", "source", "note"])).toEqual(["misfit sections/0/options/2"]);
    expect(
      misfits({ sections: [...panel.sections, { label, options: ["source"] }] }, ["legend"]),
    ).toEqual(["misfit sections/1/options/0"]);
  });

  it("say what is still in the code, only of what no control can change", () => {
    // A reference has no control, and a list by field has no place without its fields.
    expect(misfits({ code: ["source"] }, ["legend"])).toEqual([]);
    expect(misfits({ series: undefined, code: ["names", "strokes"] })).toEqual([]);
    // What a control can change, what is somewhere else and what does not exist are not.
    expect(misfits({ code: ["legend"] }, ["source"])).toEqual(["misfit code/0"]);
    expect(misfits({ code: ["names"] })).toEqual(["misfit code/0"]);
    expect(misfits({ code: ["nothing"] })).toEqual(["misfit code/0"]);
    // A list with the settings of each field of a slot is not one to draw loose; the type says so.
    const sections = [{ label, options: ["fill", "decimals", "note", "goal"] }];
    const loose = { sections, code: ["goals"] };
    expect(misfits(loose)).toEqual(["misfit code/0"]);
    expect(misfits({ ...loose, byField: { goals: "values" } })).toEqual([]);
    expect(misfits({ byField: { goals: "nothing", note: "values" } })).toEqual([
      "misfit byField/goals",
      "misfit byField/note",
    ]);
  });

  it("do not fit if a list by place goes alone, or something else goes by place", () => {
    const series = { ...lines, options: ["names", "fill"] };
    const sections = [{ label, options: ["strokes", "decimals", "note", "goals", "goal"] }];
    expect(misfits({ series, sections })).toEqual([
      "misfit series/options/1",
      "misfit sections/0/options/0",
    ]);
  });

  it("fit with a list of each thing, if no slot and no option is in two of them", () => {
    const names: PanelSeries = { ...lines, options: ["names"], paired: undefined };
    const strokes: PanelSeries = { ...lines, slot: "projection", options: ["strokes"] };
    expect(misfits({ series: [names, { ...strokes, paired: undefined }] })).toEqual([]);
    expect(seriesLists({ ...panel, series: [names, strokes] })).toEqual([names, strokes]);
    expect(seriesLists(panel)).toEqual([lines]);
    expect(seriesLists({ ...panel, series: undefined })).toEqual([]);
    // The second list would undo what the first one did.
    expect(misfits({ series: [names, { ...strokes, paired: ["values"] }] })).toEqual([
      "misfit series/1/paired/0",
    ]);
    expect(misfits({ series: [names, { ...names, options: ["strokes", "names"] }] })).toEqual([
      "misfit series/1/slot",
      "misfit series/1/options/1",
    ]);
  });

  it("do not fit with a slot, a name or a condition that does not exist", () => {
    const series = {
      ...lines,
      slot: "bars",
      paired: ["goal"],
      places: ["goals.*.series"],
    };
    expect(misfits({ series })).toEqual([
      "misfit series/slot",
      "misfit series/paired/0",
      "misfit series/places/0",
    ]);
    expect(misfits({ empty: { note: label } })).toEqual([]);
    expect(misfits({ empty: { logo: label } })).toEqual(["misfit empty/logo"]);
    expect(misfits({ labels: { logo: label }, slotValues: { note: "bars" } })).toEqual([
      "misfit labels/logo",
      "misfit slotValues/note",
    ]);
    for (const when of [
      { "goals.*.value": { option: "goals.*.kind", is: "median" } },
      { "goals.*.value": { option: "fill", is: "thick" } },
      { note: { option: "legend", is: "true" } },
      { note: { option: "fill", is: ["soft", "thick"] } },
      { note: { option: "decimals", is: true } },
      { note: { option: "fill", is: null } },
      { "goals.*.label": { option: "goals.*.value", is: null } },
      {
        note: [
          { option: "legend", is: true },
          { option: "fill", is: "thick" },
        ],
      },
      { logo: { option: "fill", is: "none" } },
      { note: { option: "legend", is: true, or: { option: "fill", is: "thick" } } },
    ]) {
      expect(misfits({ when })).toHaveLength(1);
    }
  });

  it("fit with a condition that several values meet, or a yes or a no", () => {
    for (const when of [
      { note: { option: "fill", is: ["none", "soft"] } },
      { note: { option: "legend", is: false } },
      // A number left empty, and two conditions at once.
      { note: { option: "decimals", is: null } },
      {
        note: [
          { option: "legend", is: true },
          { option: "decimals", is: null },
        ],
      },
      { note: { option: "legend", is: true, or: { option: "fill", is: "none" } } },
    ]) {
      expect(misfits({ when })).toEqual([]);
    }
  });

  it("a condition holds by itself or by the one that is enough in its place", () => {
    const on = {
      option: "legend",
      is: true,
      or: { option: "fill", is: ["none", "soft"] },
    } as const;
    const holds = (worth: Readonly<Record<string, unknown>>) =>
      conditionHolds(on, (option) => worth[option]);
    expect(holds({ legend: true, fill: "full" })).toBe(true);
    expect(holds({ legend: false, fill: "soft" })).toBe(true);
    expect(holds({ legend: false, fill: "full" })).toBe(false);
    // Of a list, it is enough that one of them has it.
    const some = { option: "goals.*.kind", is: "average" } as const;
    expect(conditionHolds(some, () => ["value", "average"])).toBe(true);
    expect(conditionHolds(some, () => ["value"])).toBe(false);
    expect(conditionHolds(some, () => [])).toBe(false);
  });

  it("take what is only of a comparison beside it, and each option only once", () => {
    const sections = [{ label, options: ["fill", "decimals", "goals", "goal"] }];
    expect(misfits({ sections, compared: ["note"] })).toEqual([]);
    expect(misfits({ compared: ["note"] })).toEqual(["misfit sections/0/options/2"]);
    expect(misfits({ sections, compared: ["note", "strokes"] })).toEqual(["misfit compared/1"]);
  });

  it("say which color is a gray on its own, always or while another option is so", () => {
    expect(misfits({ gray: { fill: null } })).toEqual([]);
    expect(misfits({ gray: { names: { option: "strokes", is: "gray" } } })).toEqual([]);
    expect(misfits({ gray: { logo: null } })).toEqual(["misfit gray/logo"]);
    expect(misfits({ gray: { names: { option: "strokes", is: "dotted" } } })).toEqual([
      "misfit gray/names",
    ]);
  });
});

describe("what only does something with the slots filled in a way (ADR 0441)", () => {
  const split = [[{ slot: "projection", from: 1 }], [{ slot: "values", from: 2 }]] as const;
  const filled =
    (counts: Readonly<Record<string, number>>) =>
    (slot: string): number =>
      counts[slot] ?? 0;

  it("is enough with one of the ways, and of each one everything has to hold", () => {
    expect(isFilled(split, filled({ values: 1 }))).toBe(false);
    expect(isFilled(split, filled({ values: 2 }))).toBe(true);
    expect(isFilled(split, filled({ values: 1, projection: 1 }))).toBe(true);
    const alone = [
      [
        { slot: "values", from: 1, upTo: 1 },
        { slot: "projection", upTo: 0 },
      ],
    ] as const;
    expect(isFilled(alone, filled({ values: 1 }))).toBe(true);
    expect(isFilled(alone, filled({ values: 1, projection: 1 }))).toBe(false);
    expect(isFilled(alone, filled({ values: 2 }))).toBe(false);
    expect(isFilled(alone, filled({}))).toBe(false);
  });

  it("a condition may also hold by it", () => {
    const either = { option: "fill", is: "soft", orFilled: split } as const;
    const holds = (fill: string, counts?: Readonly<Record<string, number>>) =>
      conditionHolds(either, () => fill, counts ? { fieldsIn: filled(counts) } : {});
    expect(holds("none", { values: 1 })).toBe(false);
    expect(holds("none", { values: 3 })).toBe(true);
    expect(holds("soft", { values: 1 })).toBe(true);
    // Nobody says how they are filled: only the option counts.
    expect(holds("none")).toBe(false);
  });

  it("fits only with the slots and the options of the type, and with something to ask", () => {
    expect(misfits({ filled: { fill: split } })).toEqual([]);
    expect(misfits({ filled: { logo: split } })).toEqual(["misfit filled/logo"]);
    for (const fill of [
      { slot: "gone", from: 1 },
      { slot: "values" },
      { slot: "values", from: 2, upTo: 1 },
    ]) {
      expect(misfits({ filled: { fill: [[fill]] } })).toEqual(["misfit filled/fill"]);
      const condition = { option: "legend", is: true, orFilled: [[fill]] };
      expect(misfits({ when: { fill: condition } })).toEqual(["misfit when/fill"]);
    }
  });
});

describe("a text of several lines (ADR 0380)", () => {
  it("is declared of a text, and of nothing else", () => {
    expect(misfits({ multiline: ["note"] })).toEqual([]);
    expect(misfits({ multiline: [] })).toEqual([]);
    // A number, a list, what is inside a list and what does not exist have no such box.
    expect(misfits({ multiline: ["goal", "names", "goals.*.label", "nothing"] })).toEqual([
      "misfit multiline/0",
      "misfit multiline/1",
      "misfit multiline/2",
      "misfit multiline/3",
    ]);
  });
});

describe("the additional shapes the panel asks for", () => {
  const when = { option: "fill", is: "soft" } as const;

  it("are those of the type that somebody could fill and something asks for", () => {
    expect(misfits({ asks: { byAxis: { when, unless: ["sum"] } } })).toEqual([]);
    expect(
      misfits({ asks: { byAxis: { when: [when, { option: "legend", is: true, or: when }] } } }),
    ).toEqual([]);
    expect(misfits({ asks: { nowhere: { when } } })).toEqual(["misfit asks/nowhere"]);
    // Its slot has no main one to take its field from.
    expect(misfits({ asks: { apart: { when } } })).toEqual(["misfit asks/apart"]);
    for (const is of ["hard", true]) {
      expect(misfits({ asks: { byAxis: { when: { option: "fill", is } } } })).toEqual([
        "misfit asks/byAxis",
      ]);
    }
    // It is enough that one of a list has it.
    expect(
      misfits({ asks: { byAxis: { when: { option: "goals.*.kind", is: "value" } } } }),
    ).toEqual([]);
    expect(misfits({ asks: { byAxis: { when: { option: "goals.*.kind", is: "sum" } } } })).toEqual([
      "misfit asks/byAxis",
    ]);
  });
});

/** A table: what is set of each column is several values, some of them a list in turn (ADR 0399). */
describe("what is set of each field of a list", () => {
  const rule = z.strictObject({
    when: z.enum(["below", "above"]).default("below"),
    value: z.number(),
  });
  const column = z.strictObject({
    label: z.string().max(60).default(""),
    display: z.enum(["auto", "bar", "trend"]).default("auto"),
    against: z.number().int().min(0).max(11).nullable().default(null),
    rules: z.array(rule).max(4).default([]),
  });
  const schema = (each: z.ZodType) =>
    z.toJSONSchema(
      z.strictObject({
        columns: z.array(each).max(12).default([]),
        views: z
          .array(z.strictObject({ column: z.number().int().min(0).max(11) }))
          .max(4)
          .default([]),
        sortBy: z.number().int().min(0).max(11).nullable().default(null),
        direction: z.enum(["up", "down"]).default("down"),
      }),
      { io: "input", target: "draft-2020-12" },
    );
  const given = schema(column);
  const table: WidgetPanel = {
    series: {
      slot: "columns",
      name: label,
      add: label,
      remove: label,
      options: ["columns"],
    },
    sections: [{ label, options: ["views", "sortBy", "direction"] }],
    add: { views: label, "columns.*.rules": label },
    ordered: ["columns.*.rules"],
    ofNumbers: { "columns.*.against": true, "columns.*.display": ["bar"] },
    needs: { "columns.*.display": { trend: "lines" } },
    when: {
      direction: { option: "sortBy", is: null, not: true },
      "columns.*.rules": { option: "columns.*.display", is: ["auto", "bar"] },
    },
    asks: { totals: { when: { option: "direction", is: "down" }, from: { values: "columns" } } },
  };
  const wrong = (patch: Partial<WidgetPanel>, from = given) =>
    panelMisfits(
      { ...table, ...patch },
      {
        slots: { columns: {} },
        extra: { totals: { values: {} }, lines: { axis: {} } },
        options: from,
        paths: new Set(optionPaths(from)),
        compares: true,
        elsewhere: [],
      },
    ).map(({ path, kind }) => `${kind} ${path.join("/")}`);

  it("is a list with the control of each value, and the lists inside it", () => {
    const control = panelControl(given, "columns");
    if (control?.kind !== "items") throw new Error("no list");
    expect(Object.keys(control.fields)).toEqual(["label", "display", "against"]);
    expect(control.lists?.rules).toMatchObject({
      kind: "items",
      maximum: 4,
      fields: { when: { kind: "choice" }, value: { kind: "number", required: true } },
    });
    // A list inside of one that is already inside is not drawn: the whole option stays in the code.
    const deeper = column.extend({
      rules: z.array(rule.extend({ steps: z.array(rule).default([]) })).default([]),
    });
    expect(panelControl(schema(deeper), "columns")).toBeNull();
  });

  it("fits with its types", () => {
    expect(wrong({})).toEqual([]);
  });

  it("does not fit with a path, a value or a shape that does not exist", () => {
    expect(wrong({ ofNumbers: { "columns.*.gone": true } })).toEqual([
      "misfit ofNumbers/columns.*.gone",
    ]);
    expect(wrong({ ofNumbers: { "columns.*.display": ["pie"] } })).toEqual([
      "misfit ofNumbers/columns.*.display",
    ]);
    // A loose option is not of any field: nothing says whether it is a number.
    expect(wrong({ ofNumbers: { sortBy: true } })).toEqual(["misfit ofNumbers/sortBy"]);
    expect(wrong({ needs: { "columns.*.display": { trend: "gone" } } })).toEqual([
      "misfit needs/columns.*.display",
    ]);
    expect(wrong({ needs: { "columns.*.display": { pie: "lines" } } })).toEqual([
      "misfit needs/columns.*.display",
    ]);
    // A yes needs it; a no draws nothing, and a text has no values to take out.
    expect(misfits({ needs: { legend: { true: "apart" } } }, ["legend", "source"])).toEqual([]);
    expect(misfits({ needs: { legend: { false: "apart" } } })).toEqual(["misfit needs/legend"]);
    expect(misfits({ needs: { note: { true: "apart" } } })).toEqual(["misfit needs/note"]);
    expect(wrong({ ordered: ["columns.*.label"] })).toEqual(["misfit ordered/0"]);
    const asks = (from: Record<string, string>) => ({
      asks: { totals: { when: { option: "direction", is: "down" } as const, from } },
    });
    expect(wrong(asks({ values: "gone" }))).toEqual(["misfit asks/totals"]);
    expect(wrong(asks({ gone: "columns" }))).toEqual(["misfit asks/totals"]);
  });

  it("a condition looks around it, never inside another list", () => {
    const on = (path: string, option: string, is: string | null) =>
      wrong({ when: { [path]: { option, is } } });
    expect(on("columns.*.rules.*.value", "columns.*.display", "bar")).toEqual([]);
    expect(on("columns.*.rules.*.value", "direction", "up")).toEqual([]);
    expect(on("columns.*.label", "direction", "up")).toEqual([]);
    // A loose option looks at what each one of a list says; one of a list, only at its own.
    expect(on("sortBy", "columns.*.display", "bar")).toEqual([]);
    expect(on("columns.*.label", "views.*.column", null)).toEqual(["misfit when/columns.*.label"]);
    expect(on("columns.*.label", "columns.*.rules.*.when", "above")).toEqual([
      "misfit when/columns.*.label",
    ]);
  });

  it("a condition may ask whether a list has any", () => {
    const some = { option: "columns.*.rules", is: null, not: true } as const;
    expect(conditionHolds(some, () => [])).toBe(false);
    expect(conditionHolds(some, () => [{ value: 1 }])).toBe(true);
    expect(wrong({ when: { "columns.*.against": some } })).toEqual([]);
    expect(wrong({ when: { direction: { option: "views", is: null } } })).toEqual([]);
    expect(wrong({ when: { direction: { option: "views", is: "one" } } })).toEqual([
      "misfit when/direction",
    ]);
  });

  it("a condition may also hold while the widget is compared", () => {
    const either = { option: "direction", is: "up", orCompared: true } as const;
    expect(conditionHolds(either, () => "down")).toBe(false);
    expect(conditionHolds(either, () => "down", { compared: true })).toBe(true);
    const never = { ...either, orCompared: false };
    expect(conditionHolds(never, () => "down", { compared: true })).toBe(false);
    expect(wrong({ when: { sortBy: either } })).toEqual([]);
    // Of a type that compares nothing it would never hold.
    const fill = { option: "fill", is: "none", orCompared: true } as const;
    expect(misfits({ when: { legend: fill } })).toContain("misfit when/legend");
  });

  it("a condition may also hold by what the column holds", () => {
    const numbers = { option: "columns.*.against", is: null, not: true, orOf: "numbers" } as const;
    expect(conditionHolds(numbers, () => null, { of: "numbers" })).toBe(true);
    expect(conditionHolds(numbers, () => null, { of: "names" })).toBe(false);
    expect(conditionHolds(numbers, () => null)).toBe(false);
    expect(conditionHolds(numbers, () => 2, { of: "names" })).toBe(true);
    expect(wrong({ when: { "columns.*.label": numbers } })).toEqual([]);
    // A loose option is not of any column.
    const loose = { option: "direction", is: "up", orOf: "names" } as const;
    expect(wrong({ when: { sortBy: loose } })).toEqual(["misfit when/sortBy"]);
  });

  it("a condition may ask for any other value", () => {
    const other = { option: "sortBy", is: null, not: true } as const;
    expect(conditionHolds(other, () => null)).toBe(false);
    expect(conditionHolds(other, () => 0)).toBe(true);
  });
});

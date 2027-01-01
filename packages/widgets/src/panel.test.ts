/** What is configured on screen (ADR 0329): each option with the control its schema asks for. */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  conditionHolds,
  optionFieldRef,
  optionPaths,
  type PanelSeries,
  panelControl,
  panelMisfits,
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
    { slots, extra, options, paths: new Set(optionPaths(options)), elsewhere },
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

  it("is none for what cannot be changed with one: a reference, or what does not exist", () => {
    expect(panelControl(options, "source")).toBeNull();
    expect(panelControl(options, "color")).toBeNull();
    expect(panelControl(null, "legend")).toBeNull();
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
      { "goals.*.value": { option: "fill", is: "none" } },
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

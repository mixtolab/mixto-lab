import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(
    readFileSync(new URL(`../schemas/findings.v${version}.json`, import.meta.url), "utf8"),
  );
const frozen = { 1: frozenOf(1), 2: frozenOf(2) };

type Examples = NonNullable<Parameters<typeof checkWidgetContract>[1]["examples"][1]>;
type Data = NonNullable<PageWidget["data"]>;

const sum = (name: string) => ({ name, agg: "sum", field: name }) as const;

const data: Data = {
  dataset: "sales",
  params: {},
  shape: { groupBy: ["store", "week"], measures: [sum("sales"), sum("goal")] },
  slots: { member: ["store"], axis: ["week"], value: ["sales"], goal: ["goal"] },
};
const withoutGoal: Data = {
  ...data,
  shape: { groupBy: ["store", "week"], measures: [sum("sales")] },
  slots: { member: ["store"], axis: ["week"], value: ["sales"] },
};

const first: Examples = {
  basic: { parts: { options: {}, data } },
  sentence: {
    parts: {
      options: {
        look: "sentence",
        limit: 5,
        names: [{ value: "Coast", icon: "waves", accent: "chart2" }],
        abbreviate: "auto",
      },
      data: {
        ...data,
        shape: { groupBy: ["store"], measures: [sum("sales"), sum("goal")] },
        slots: { member: ["store"], value: ["sales"], goal: ["goal"] },
      },
    },
  },
};

/** Version 2 (ADR 0411) takes those of 1 as they were, and what is only its own. */
const asItWas = (examples: Examples): Examples =>
  Object.fromEntries(
    Object.entries(examples).map(([name, example]) => [
      name,
      { ...example, parts: widget.upgrades[1]?.(example.parts) ?? example.parts },
    ]),
  );
const second: Examples = {
  ...asItWas(first),
  usual: { parts: { options: {}, data: withoutGoal } },
  complete: {
    parts: {
      options: {
        every: "week",
        against: "year",
        goalIs: "stay",
        goodWhen: "down",
        often: "more",
        news: [{ says: "fall", name: "The drops" }, { says: "missed" }],
        order: "listed",
        change: "both",
        showRank: true,
        showShare: true,
        color: "low",
        format: "currency",
      },
      data,
    },
  },
};

describe("findings", () => {
  it("passes the widget contract suite", async () => {
    const report = await checkWidgetContract(widget, {
      frozen,
      examples: { 1: first, 2: second },
    });
    expect(report).toEqual([]);
  });

  it("no longer asks for a goal, which version 1 could not do without", async () => {
    const noGoal: Examples = { basic: { parts: { options: {}, data: withoutGoal } } };
    const problems = await checkWidgetContract(widget, {
      frozen,
      examples: { 1: noGoal, 2: second },
    });
    expect(problems.map(({ path }) => path)).toContain("/examples/1/basic/parts/data/slots/goal");
    expect(widget.versions[2]?.data?.slots.goal?.min).toBe(0);
  });

  it("asks the source for what it can not add up by itself, and for what was before", () => {
    const declared = widget.versions[2]?.data;
    expect(declared?.wholes).toEqual({ all: { axis: 1 } });
    expect(declared?.before).toBeGreaterThanOrEqual(24);
  });
});

import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = {
  1: JSON.parse(readFileSync(new URL("../schemas/findings.v1.json", import.meta.url), "utf8")),
};

type Data = NonNullable<PageWidget["data"]>;

const sum = (name: string) => ({ name, agg: "sum", field: name }) as const;

const data: Data = {
  dataset: "sales",
  params: {},
  shape: { groupBy: ["store", "week"], measures: [sum("sales"), sum("goal")] },
  slots: { member: ["store"], axis: ["week"], value: ["sales"], goal: ["goal"] },
};

describe("findings", () => {
  it("passes the widget contract suite", async () => {
    const report = await checkWidgetContract(widget, {
      frozen,
      examples: {
        1: {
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
        },
      },
    });
    expect(report).toEqual([]);
  });

  it("asks for a goal: without one there is nothing to compare with", async () => {
    const report = await checkWidgetContract(widget, {
      frozen,
      examples: {
        1: {
          basic: {
            parts: {
              options: {},
              data: { ...data, slots: { member: ["store"], value: ["sales"] } },
            },
          },
        },
      },
    });
    expect(report.map((problem) => problem.path)).toEqual([
      "/examples/1/basic/parts/data/slots/goal",
    ]);
  });
});

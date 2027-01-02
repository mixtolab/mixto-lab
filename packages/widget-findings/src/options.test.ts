import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, NEWS, readOptions, told } from "./options";

const schema = widget.versions[2]?.options;

describe("the options of what happened", () => {
  it("are the same ones for the schema and for whoever draws it", () => {
    expect(schema?.parse({})).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(undefined)).toEqual(DEFAULT_OPTIONS);
    const given = {
      look: "list",
      about: "goal",
      every: "week",
      against: "year",
      running: "in",
      goalIs: "stay",
      goodWhen: "down",
      often: "more",
      news: [{ says: "fall", name: "The drops" }, told("highest")],
      order: "listed",
      maxGroups: 3,
      each: 2,
      limit: 40,
      names: [{ value: "Coast", icon: "waves", accent: "chart2" }],
      color: "low",
      change: "both",
      changeDecimals: 0,
      totalName: "The country",
      decimals: 2,
      abbreviate: "auto",
    };
    expect(readOptions(given)).toEqual(readOptions(schema?.parse(given)));
    expect(readOptions(given)).toMatchObject(given);
  });

  it("keep what is known of what came wrong", () => {
    expect(
      readOptions({ look: "pie", each: 0, limit: 4.5, showQuiet: "yes", news: "all" }),
    ).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ news: [{ says: "weather", name: "" }, { says: "up" }] }).news).toEqual([
      told("up"),
    ]);
  });

  it("offer everything that can be told, each once", () => {
    expect(new Set(NEWS).size).toBe(NEWS.length);
    expect(DEFAULT_OPTIONS.news.map(({ says }) => says)).toEqual(NEWS);
  });
});

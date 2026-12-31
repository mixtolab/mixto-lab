/**
 * What an option asks to load (ADR 0350), and that with only that it is drawn as with the whole
 * library.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chartTheme, factoryTheme } from "@mixto/core";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MODULES, modulesOf } from "./modules";
import { CHART_SERIES_TYPES, type ChartOption, drawableOption } from "./option";
import { declaredTones } from "./style";
import { FIXTURES } from "./testing/fixtures";
import { MARKED } from "./testing/marked-values";
import { VARIANTS } from "./testing/variants";

const theme = chartTheme(factoryTheme, "light");

describe("the modules of an option", () => {
  const line = { type: "line", data: [1] } as const;

  it("asks for nothing without series", () => {
    expect(modulesOf({ series: [] })).toEqual([]);
  });

  it("asks only for the line of a line chart", () => {
    expect(modulesOf({ xAxis: {}, yAxis: {}, series: [line] })).toEqual(["line"]);
  });

  it.each(CHART_SERIES_TYPES)("has the module of the series %s", (type) => {
    expect(modulesOf({ series: [{ type }] })).toContain(type);
  });

  it("adds the parts and the marks the option brings, once each", () => {
    const marked = { ...line, markLine: {}, markArea: {}, markPoint: {} };
    const option: ChartOption = {
      legend: {},
      dataZoom: [{ type: "inside" }],
      visualMap: {},
      series: [marked, marked, { type: "bar" }],
    };
    expect(modulesOf(option)).toEqual([
      "bar",
      "line",
      "dataZoom",
      "legend",
      "markArea",
      "markLine",
      "markPoint",
      "visualMap",
    ]);
  });

  it("gives a radar its axes although the option leaves them to the library", () => {
    expect(modulesOf({ series: [{ type: "radar" }] })).toEqual(["radar", "radarAxes"]);
  });

  // What the layer adds on its own needs its module too: no option names it, and without it the
  // library leaves it out and says nothing.
  it.each([...Object.entries(FIXTURES), ...VARIANTS])(
    "%s: asks for all that is drawn",
    (_, option) => {
      const delivered = drawableOption(option, false, MARKED, declaredTones(theme));
      expect(modulesOf(option)).toEqual(modulesOf(delivered as unknown as ChartOption));
    },
  );

  it("asks for every module among the most an option can bring", () => {
    const marks = { markLine: {}, markArea: {}, markPoint: {} };
    const everything = modulesOf({
      legend: {},
      dataZoom: {},
      radar: {},
      visualMap: {},
      series: CHART_SERIES_TYPES.map((type) => ({ type, ...marks })),
    });
    expect(everything).toEqual(Object.keys(MODULES));
  });
});

describe("drawn with only its modules", () => {
  const names = [...Object.keys(FIXTURES), ...VARIANTS.map(([name]) => name)];
  let folder: string;
  let script: string;

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), "mixto-modules-"));
    script = join(folder, "page.mjs");
    await build({
      entryPoints: [fileURLToPath(new URL("./testing/on-demand-page.ts", import.meta.url))],
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: script,
      logLevel: "silent",
    });
  }, 60_000);
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  const drawn = async (index: number, mode: "all" | "needed") => {
    const run = await promisify(execFile)(process.execPath, [script, String(index), mode], {
      maxBuffer: 32 * 1024 * 1024,
    });
    return { svg: run.stdout, warned: run.stderr };
  };

  it.each(names.map((name, index) => [name, index] as const))("%s", async (_, index) => {
    const [needed, all] = await Promise.all([drawn(index, "needed"), drawn(index, "all")]);
    expect(needed.warned).toBe("");
    expect(needed.svg).toContain("<svg");
    expect(needed.svg).toBe(all.svg);
  });
});

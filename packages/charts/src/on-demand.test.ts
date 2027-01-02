import { chartTheme, factoryTheme } from "@mixto/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChartModule } from "./modules";
import { chartAfterModules } from "./on-demand";
import type { ChartHandle, ChartSettings } from "./open";
import type { ChartOption } from "./option";

const theme = chartTheme(factoryTheme, "light");
const dark = chartTheme(factoryTheme, "dark");
const line: ChartOption = { series: [{ type: "line", data: [1] }] };
const more: ChartOption = { series: [{ type: "line", data: [1, 2] }] };
const bar: ChartOption = { series: [{ type: "bar", data: [1] }] };

const settings = (over: Partial<ChartSettings> = {}) =>
  ({ theme, option: line, language: "en", motion: false, values: {}, ...over }) as ChartSettings;

/** The library stood in for: what was opened, what each chart was told and what was loaded. */
function library(have: readonly ChartModule[] = []) {
  const registered = new Set<ChartModule>(have);
  const opened: ChartSettings[] = [];
  const told: string[] = [];
  const asked: ChartModule[][] = [];
  const waiting: { arrive: () => void; fail: () => void }[] = [];
  const open = (given: ChartSettings): ChartHandle => {
    const at = opened.push(given) - 1;
    return {
      setOption: () => told.push(`${at} option`),
      setTheme: () => told.push(`${at} theme`),
      resize: () => told.push(`${at} resize`),
      repaint: () => told.push(`${at} repaint`),
      point: () => told.push(`${at} point`),
      heightOf: (value) => at * 100 + value,
      valueAt: (height) => at * 100 - height,
      dispose: () => told.push(`${at} dispose`),
    };
  };
  const load = (modules: readonly ChartModule[]) => {
    asked.push([...modules]);
    return new Promise<void>((resolve, reject) => {
      waiting.push({
        arrive: () => {
          for (const module of modules) registered.add(module);
          resolve();
        },
        fail: () => reject(new Error("no file")),
      });
    });
  };
  const chart = (given = settings()) =>
    chartAfterModules(given, open, load, () => new Set(registered));
  const settle = async (how: "arrive" | "fail" = "arrive") => {
    waiting.shift()?.[how]();
    await new Promise(setImmediate);
  };
  return { chart, settle, opened, told, asked };
}

afterEach(() => vi.restoreAllMocks());

describe("a chart drawn when its modules are there", () => {
  it("is drawn at once with what is already registered", () => {
    const { chart, opened, asked } = library(["line"]);
    chart();
    expect(opened).toHaveLength(1);
    expect(asked).toEqual([]);
  });

  it("waits for what is missing, and draws the last data and theme", async () => {
    const { chart, settle, opened, told, asked } = library();
    const handle = chart();
    handle.setOption(more);
    handle.setTheme(dark);
    handle.resize();
    handle.point(0);
    expect(opened).toEqual([]);
    await settle();
    expect(asked).toEqual([["line"]]);
    expect(opened).toEqual([settings({ option: more, theme: dark })]);
    expect(told).toEqual([]);
  });

  it("is not drawn if it is released while waiting", async () => {
    const { chart, settle, opened } = library();
    chart().dispose();
    await settle();
    expect(opened).toEqual([]);
  });

  it("keeps the drawing until a new module arrives, and is then made again without entering", async () => {
    const { chart, settle, opened, told } = library(["line"]);
    const pace = { duration: 100, easing: "linear" };
    const handle = chart(settings({ motion: pace }));
    handle.setOption(more);
    handle.setOption(bar);
    expect(told).toEqual(["0 option"]);
    await settle();
    expect(told).toEqual(["0 option", "0 dispose"]);
    expect(opened.map(({ option, motion }) => ({ option, motion }))).toEqual([
      { option: line, motion: pace },
      { option: bar, motion: true },
    ]);
  });

  it("is made again for a module somebody else registered after it was made", async () => {
    // The chart was created with the line only; the bar is registered by the time it asks for it.
    const registered = new Set<ChartModule>(["line"]);
    const opened: ChartSettings[] = [];
    const handle = chartAfterModules(
      settings(),
      (given) => {
        opened.push(given);
        return {
          setOption() {},
          setTheme() {},
          resize() {},
          repaint() {},
          point() {},
          heightOf: () => null,
          valueAt: () => null,
          dispose() {},
        };
      },
      () => Promise.reject(new Error("nothing to load")),
      () => new Set(registered),
    );
    registered.add("bar");
    handle.setOption(bar);
    expect(opened.map(({ option }) => option)).toEqual([line, bar]);
  });

  it("asks again for what arrived changed while loading", async () => {
    const { chart, settle, opened, asked } = library();
    chart().setOption(bar);
    await settle();
    expect(opened).toEqual([]);
    await settle();
    expect(asked).toEqual([["line"], ["bar"]]);
    expect(opened.map(({ option }) => option)).toEqual([bar]);
  });

  it("asks again with the next data if a file did not arrive", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const { chart, settle, opened, asked } = library();
    const handle = chart();
    await settle("fail");
    expect(said).toHaveBeenCalledTimes(1);
    handle.setOption(more);
    await settle();
    expect(asked).toEqual([["line"], ["line"]]);
    expect(opened.map(({ option }) => option)).toEqual([more]);
  });

  it("says where a value goes only on the drawing of the latest data", async () => {
    const { chart, settle } = library();
    const handle = chart();
    const read = () => [handle.heightOf(7), handle.valueAt(7)];
    expect(read()).toEqual([null, null]);
    await settle();
    expect(read()).toEqual([7, -7]);
    handle.setOption(more);
    expect(read()).toEqual([7, -7]);
    // What is still seen is the previous drawing, with another scale.
    handle.setOption(bar);
    expect(read()).toEqual([null, null]);
    await settle();
    expect(read()).toEqual([107, 93]);
  });

  it("rejects when asked for an option that cannot be drawn", () => {
    const { chart } = library();
    const styled = { ...line, color: ["red"] } as ChartOption;
    expect(() => chart().setOption(styled)).toThrow("chart option color");
  });
});

/** What is drawn of a page says which data are asked for (ADR 0459). */
import { describe, expect, it } from "vitest";
import { createDataController, type DataWidget } from "./data-controller";
import type { PageDataState } from "./data-state";
import { allDrawn, dataArrived, NO_SIGHTS, widgetsInSight, withSight } from "./in-sight";
import type { WidgetDataRequest } from "./protocol";

const widget = (id: string, parent: [string, string] | null = null, hasData = true) => ({
  id,
  parent: parent && { widget: parent[0], area: parent[1] },
  hasData,
  uses: ["period"],
});
/** A row of figures over two tabs: the first has a chart inside a section, and the second a table. */
const PAGE = [
  widget("figures"),
  widget("tabs", null, false),
  widget("section", ["tabs", "one"], false),
  widget("chart", ["section", "body"]),
  widget("table", ["tabs", "two"]),
];
const seen = (...cells: [string, boolean][]) =>
  cells.reduce((sights, [id, drawn]) => withSight(sights, id, drawn), NO_SIGHTS);
const names = (widgets: readonly { id: string }[]) => widgets.map(({ id }) => id);

describe("what is in sight", () => {
  it("is what is drawn, in the order of the page: not what is in a closed tab", () => {
    const sights = seen(["chart", true], ["section", true], ["tabs", true], ["figures", true]);
    expect(names(widgetsInSight(PAGE, sights))).toEqual(["figures", "tabs", "section", "chart"]);
    expect(names(widgetsInSight(PAGE, withSight(sights, "chart", null)))).not.toContain("chart");
    // Saying the same again is not a change: nothing is drawn again because of it.
    expect(withSight(sights, "chart", true)).toBe(sights);
    expect(withSight(sights, "table", null)).toBe(sights);
  });

  it("is all there when each container has drawn what it holds, also the one inside another", () => {
    expect(allDrawn(PAGE, NO_SIGHTS)).toBe(false);
    expect(allDrawn(PAGE, seen(["figures", true], ["tabs", false]))).toBe(false);
    const inside = seen(["figures", true], ["tabs", true], ["section", false]);
    expect(allDrawn(PAGE, inside)).toBe(false);
    expect(allDrawn(PAGE, withSight(inside, "section", true))).toBe(true);
    // A control that a container was lent is drawn by it, if it has where.
    const lent = [{ ...widget("tabs", null, false), beside: ["filter"] }, widget("filter")];
    expect(allDrawn(lent, seen(["tabs", true]))).toBe(true);
    expect(allDrawn([], NO_SIGHTS)).toBe(true);
  });

  it("has arrived well or badly, without waiting for what is not seen", () => {
    const failed = { kind: "error", reason: "internal", sourceClass: null } as const;
    const data: PageDataState = { figures: failed, chart: { kind: "loading" } };
    expect(dataArrived([widget("figures"), widget("tabs", null, false)], data)).toBe(true);
    expect(dataArrived([widget("figures"), widget("chart")], data)).toBe(false);
    expect(dataArrived([widget("table")], data)).toBe(false);
  });
});

describe("asking for the data of what is in sight", () => {
  it("asks for a tab when it is opened, and not again on coming back to it", () => {
    const asked: WidgetDataRequest[] = [];
    const controller = createDataController({
      source: {
        load: (request) => {
          asked.push(request);
          return new Promise(() => undefined);
        },
      },
      versionId: "v",
      variables: {},
      onChange: () => undefined,
    });
    const show = (ids: string[], period: string) =>
      controller.update(
        { period },
        PAGE.filter((one): one is typeof one & DataWidget => one.hasData && ids.includes(one.id)),
      );
    const last = () => asked.at(-1)?.widgets;
    show(["figures", "chart"], "may");
    expect(last()).toEqual(["figures", "chart"]);
    show(["figures", "table"], "may");
    expect(last()).toEqual(["table"]);
    show(["figures", "chart"], "may");
    expect(asked).toHaveLength(2);
    // What changed while it was closed is asked for when it is seen again.
    show(["figures", "chart"], "june");
    expect(last()).toEqual(["figures", "chart"]);
    show(["figures", "table"], "june");
    expect(last()).toEqual(["table"]);
    controller.stop();
  });
});

/**
 * Every control the panel offers changes what is drawn where it is offered, and none breaks it, also
 * without rows and with one (ADR 0362).
 */
import { readFileSync } from "node:fs";
import { checkChartOption } from "@mixto/charts";
import { factoryTheme } from "@mixto/core";
import {
  conditionHolds,
  conditionsOf,
  type WidgetResult,
  type WidgetViewProps,
} from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import PercentBars from "./component";
import { widget } from "./index";

// What the chart is asked for, once the layer took it for good.
vi.mock("@mixto/widgets-kit/chart", async (original) => ({
  ...(await original<typeof import("@mixto/widgets-kit/chart")>()),
  WidgetChart: ({ option }: { option: unknown }) => {
    checkChartOption(option as Parameters<typeof checkChartOption>[0]);
    return <pre>{JSON.stringify(option)}</pre>;
  },
}));

const texts = JSON.parse(
  readFileSync(new URL("../../../apps/web/messages/en.json", import.meta.url), "utf8"),
);

const draw = (main: WidgetResult, options: Record<string, unknown>) => {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "percent-bars",
    options,
    data: { main, extra: {} },
    locale: "en",
    format: {
      environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
  };
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      messages={texts}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <ChartThemeProvider tokens={factoryTheme}>
        <PercentBars {...props} />
      </ChartThemeProvider>
    </NextIntlClientProvider>,
  );
};

const panel = widget.versions[1]?.panel;
const controls = panel?.sections.flatMap((section) => section.options) ?? [];
const factory = widget.versions[1]?.options.parse({}) as Record<string, unknown>;
const shown = (option: string, options: Record<string, unknown>) =>
  conditionsOf(panel?.when?.[option]).every((condition) =>
    conditionHolds(condition, (name) => ({ ...factory, ...options })[name]),
  );

/** For each control, values to move it to. */
const OTHERS: Record<string, readonly unknown[]> = {
  orientation: ["horizontal", "vertical"],
  showLegend: [false, true],
  showLabels: [false, true],
  maxCategories: [2, 50],
  maxSeries: [2, 12],
};

const names = ["a", "b", "c", "d"];
const result = (rows: unknown[][]): WidgetResult => ({
  columns: [
    { name: "store", type: "text", role: "dimension" },
    { name: "channel", type: "text", role: "dimension" },
    { name: "sold", type: "decimal", role: "measure" },
  ],
  rows,
  slots: { category: ["store"], series: ["channel"], values: ["sold"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

const many = result(names.flatMap((store) => names.map((channel) => [store, channel, "1"])));
/** A form, its data and options, and the controls that have nothing to change in it. */
const FORMS: [string, WidgetResult, Record<string, unknown>, readonly string[]][] = [
  ["lying down", many, { maxCategories: 3, maxSeries: 3 }, []],
  ["standing", many, { orientation: "vertical", maxCategories: 3, maxSeries: 3 }, []],
];
const BARE: [string, WidgetResult][] = [
  ["without rows", result([])],
  ["with one row", result([["a", "a", "1"]])],
];

describe("the controls of the panel", () => {
  it("have something to try each", () => {
    expect(controls.length).toBeGreaterThan(0);
    expect(Object.keys(OTHERS).sort()).toEqual([...controls].sort());
  });

  it.each(FORMS)("each one offered changes what is drawn: %s", (_, main, base, idle) => {
    expect(controls).not.toEqual([]);
    for (const option of controls.filter((one) => shown(one, base))) {
      if (idle.includes(option)) continue;
      const before = draw(main, base);
      // One value at least: two of them may write the same (abbreviating a million or more).
      const changes = (OTHERS[option] ?? []).some(
        (value) => draw(main, { ...base, [option]: value }) !== before,
      );
      expect(changes, option).toBe(true);
    }
  });

  it.each(BARE)("none breaks it %s", (_, main) => {
    expect(controls).not.toEqual([]);
    for (const option of controls) {
      for (const value of OTHERS[option] ?? []) {
        expect(draw(main, { [option]: value }), `${option} ${value}`).not.toBe("");
      }
    }
  });
});

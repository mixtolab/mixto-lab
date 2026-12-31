/**
 * Every control the panel offers changes what is drawn where it is offered, and none breaks it, also
 * without rows and with one (ADR 0362).
 */
import { readFileSync } from "node:fs";
import {
  conditionHolds,
  conditionsOf,
  type WidgetResult,
  type WidgetViewProps,
} from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import GoalGauge from "./component";
import { widget } from "./index";

const texts = JSON.parse(
  readFileSync(new URL("../../../apps/web/messages/en.json", import.meta.url), "utf8"),
);

const draw = (main: WidgetResult, options: Record<string, unknown>) => {
  const props: WidgetViewProps<ReactNode> = {
    id: "a",
    type: "goal-gauge",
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
      <GoalGauge {...props} />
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
  goal: [null, 3_000_000],
  highlightReached: [false, true],
  accent: ["chart1", "chart2", "chart6"],
  showValue: [false, true],
  format: ["auto", "number", "percent"],
  decimals: [0, 4],
  abbreviate: ["always", "never"],
};

const result = (rows: unknown[][], withGoal = false): WidgetResult => ({
  columns: [
    { name: "sold", type: "decimal", role: "measure", format: "currency", decimals: 1 },
    { name: "goal", type: "decimal", role: "measure", format: "currency", decimals: 1 },
  ],
  rows,
  slots: withGoal ? { value: ["sold"], goal: ["goal"] } : { value: ["sold"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
});

const value = "1500000.5";
/** A form, its data and options, and the controls that have nothing to change in it. */
const FORMS: [string, WidgetResult, Record<string, unknown>, readonly string[]][] = [
  // Below the goal there is nothing to highlight; a goal in the data wins over the written one.
  [
    "short of a goal in the data",
    result([[value, "2000000"]], true),
    {},
    ["goal", "highlightReached"],
  ],
  ["past a goal in the data", result([[value, "1000000"]], true), {}, ["goal", "accent"]],
  ["short of a written goal", result([[value, null]]), { goal: 2_000_000 }, ["highlightReached"]],
];
const BARE: [string, WidgetResult][] = [
  ["without rows", result([])],
  ["with one empty row", result([[null, null]], true)],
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

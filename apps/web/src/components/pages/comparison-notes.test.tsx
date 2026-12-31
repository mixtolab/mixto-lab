import type { WidgetResult } from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import en from "../../../messages/en.json";
import { ComparisonNotes, looksWeekly } from "./comparison-notes";

const points = (...days: (string | null)[]): WidgetResult => ({
  columns: [{ name: "date", type: "date", role: "dimension" }],
  rows: days.map((day) => [day]),
  slots: {},
  restRow: null,
  rowsBeforeLimit: days.length,
  truncated: false,
});

it("the weekly hint needs distinct dates and uses the workspace clock", () => {
  expect(looksWeekly(points())).toBe(false);
  expect(looksWeekly(points(null, "2026-03-09", "2026-03-09"))).toBe(false);
  expect(looksWeekly(points("2026-03-09", "2026-03-10", "2026-03-16"))).toBe(false);
  expect(looksWeekly(points("2026-03-09T00:00:00Z", "2026-03-15T23:30:00Z"), "Europe/Madrid")).toBe(
    true,
  );
});

it("the editor offers Week on a comparison only while its unit is undeclared", () => {
  const box = { x: 0, y: 0, w: 3, h: 2 };
  const render = (unit?: string) => {
    const written = JSON.stringify({
      schemaVersion: unit ? 5 : 4,
      title: "Totals",
      models: {},
      variables: {},
      datasets: {},
      widgets: [
        {
          id: "trend",
          type: "line",
          typeVersion: 1,
          title: "Trend",
          layout: { phone: box, tablet: box, desktop: box },
          options: {},
          data: {
            dataset: "sales",
            params: {},
            slots: {},
            compare: { against: { kind: "previous_year" }, unit },
          },
        },
      ],
    });
    const main = points("2026-03-09", "2026-03-16", "2026-03-23");
    return renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <ComparisonNotes
          written={written}
          timeZone="UTC"
          disabled={false}
          data={{ trend: { kind: "ready", stale: false, data: { main, extra: {} } } }}
          edit={() => {
            throw new Error("rendering must leave the document alone");
          }}
        />
      </NextIntlClientProvider>,
    );
  };
  expect(render()).toContain('value="week"');
  expect(render("day")).toBe("");
  expect(render("week")).toBe("");
});

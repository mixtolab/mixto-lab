import { readFileSync } from "node:fs";
import type { WidgetVariable, WidgetViewProps } from "@mixto/widgets";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import ControlDateRange, { RangePanel } from "./component";

/** The period control in English, with the format of Chile (ADR 0372). */
const messages = JSON.parse(
  readFileSync(new URL("../../../apps/web/messages/en.json", import.meta.url), "utf8"),
);
const variable: WidgetVariable = {
  name: "period",
  label: "Period",
  type: "date_range",
  itemType: null,
  value: { kind: "fixed", from: "2026-10-05", to: "2026-12-27" },
  isDefault: true,
  choices: [],
};
const props: WidgetViewProps<ReactNode> = {
  id: "control",
  type: "control-date-range",
  options: {},
  data: null,
  locale: "en",
  format: {
    environment: {
      locale: "es-CL",
      words: "en",
      timeZone: "UTC",
      currency: "CLP",
      weekStart: 1,
    },
    reasonText: (reason) => `(${reason})`,
  },
  areas: {},
  interactions: {
    events: { change: { writes: ["period"], selects: [], clears: [], opens: false } },
    variables: { period: variable },
    emit: () => undefined,
  },
};
const draw = (part: ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {part}
    </NextIntlClientProvider>,
  ).replace(/\s/gu, " ");

it("the chip says its months in the language of the screen", () => {
  expect(draw(<ControlDateRange {...props} />)).toContain("Oct 5 – Dec 27");
});

it("and so does the month sheet, with the chosen range in the figures of the format", () => {
  const sheet = draw(<RangePanel {...props} />);
  expect(sheet).toContain("October 2026");
  expect(sheet).toContain('abbr="Monday"');
  expect(sheet).toContain("05-10-2026 to 27-12-2026");
  expect(sheet).not.toMatch(/octubre|lunes/u);
});

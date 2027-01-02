/** Which ones of some values there are, in the panel of a widget (ADR 0466). */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import en from "../../../messages/en.json";
import { PanelPicks } from "./panel-fields";

const boxes = (chosen: readonly string[], maximum: number | null = null) => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <PanelPicks
        label="Shortcuts"
        values={["today", "week", "month"]}
        chosen={chosen}
        minimum={1}
        maximum={maximum}
        names={(value) => `The ${value}`}
        onChange={() => {}}
      />
    </NextIntlClientProvider>,
  );
  const state = [...html.matchAll(/<input[^>]*>/g)].map(
    ([input]) =>
      `${/ checked/.test(input) ? "on" : "off"}${/ disabled/.test(input) ? " fixed" : ""}`,
  );
  return { html, state };
};

it("is one box for each value, by its name and in the order of the values", () => {
  const { html, state } = boxes(["month", "today"]);
  expect(state).toEqual(["on", "off", "on"]);
  expect(html).toMatch(/The today.*The week.*The month/);
  expect(html).not.toContain("has to stay");
});

it("does not let the last one it needs go, and says why", () => {
  const { html, state } = boxes(["week"]);
  expect(state).toEqual(["off", "on fixed", "off"]);
  expect(html).toContain("At least one has to stay.");
});

it("does not take one more than fit", () => {
  expect(boxes(["today", "week"], 2).state).toEqual(["on", "on", "off fixed"]);
});

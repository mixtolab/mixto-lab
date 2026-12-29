import type { WidgetViewProps } from "@mixto/widgets";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import FilterBarWidget from "./component";

const props: WidgetViewProps<ReactNode> = {
  id: "f",
  type: "filter-bar",
  options: {},
  data: null,
  locale: "es",
  format: {
    environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
    reasonText: (reason) => reason,
  },
  areas: { filters: <p>filtros</p>, other: <p>another area</p> },
};

describe("the filter bar", () => {
  it("draws its area as one line that scrolls, and nothing else", () => {
    const html = renderToStaticMarkup(<FilterBarWidget {...props} />);
    expect(html).toContain("<p>filtros</p></div>");
    expect(html).not.toContain("another area");
    for (const rule of ["flex!", "gap-2!", "flex-nowrap", "overflow-x-auto", "shrink-0"]) {
      expect(html).toContain(rule);
    }
  });

  it("keeps what a filter lays over itself inside the line, so the page never widens", () => {
    const html = renderToStaticMarkup(<FilterBarWidget {...props} />);
    expect(html).toContain("[&amp;&gt;[data-mx-grid]&gt;*]:relative");
  });
});

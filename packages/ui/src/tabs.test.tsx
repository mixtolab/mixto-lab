/** The tab bar as the approved sample draws it (ADR 0296). */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Tabs } from "./tabs";

const html = renderToStaticMarkup(
  <Tabs
    label="Views"
    sticky
    items={[
      { id: "one", label: "One", content: "1" },
      { id: "two", label: "Two", content: "2" },
    ]}
  />,
);

describe("the tab bar", () => {
  it("underlines the open tab in the text color, not the accent", () => {
    expect(html).toMatch(/aria-selected="true"[^>]*class="[^"]*border-foreground/);
    expect(html).not.toContain("border-primary");
  });

  it("stays on the page's own background when it sticks, since no card holds it", () => {
    expect(html).toMatch(/role="tablist"[^>]*class="[^"]*sticky [^"]*bg-background/);
  });
});

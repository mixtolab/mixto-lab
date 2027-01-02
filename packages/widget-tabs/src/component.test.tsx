import { readFileSync } from "node:fs";
import type { WidgetInteractions, WidgetViewProps } from "@mixto/widgets";
import { BesideControlsProvider } from "@mixto/widgets-kit/beside-controls";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import TabsWidget from "./component";
import { widget } from "./index";

type Language = "es" | "en";

/** The app texts, the same a person sees: none is copied here. */
const messages = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );

const TABS = {
  tabs: [
    { id: "resumen", label: "Resumen" },
    { id: "detalle", label: '<img src="x" onerror="alert(1)">' },
  ],
};

const bound = (
  value: string | null,
  type: "text" | "choice" | "number" = "text",
): WidgetInteractions => ({
  events: { change: { writes: ["vista"], selects: [], clears: [], opens: false } },
  variables: {
    vista: {
      name: "vista",
      label: "Vista",
      type,
      itemType: null,
      value,
      isDefault: false,
      choices: [],
    },
  },
  emit: () => {},
});

function render(
  options: unknown,
  interactions?: WidgetInteractions,
  language: Language = "es",
  problems: string[] = [],
  beside: ReactNode = null,
): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "p",
    type: "tabs",
    options,
    data: null,
    locale: language,
    format: {
      environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => reason,
    },
    areas: { resumen: <p>área resumen</p>, detalle: <p>área detalle</p> },
    interactions,
  };
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={language}
      messages={messages(language)}
      timeZone="UTC"
      onError={(error) => problems.push(error.message)}
    >
      <BesideControlsProvider value={beside}>
        <TabsWidget {...props} />
      </BesideControlsProvider>
    </NextIntlClientProvider>,
  );
}

const selected = (html: string) =>
  [...html.matchAll(/role="tab"[^>]*aria-selected="true"[^>]*>([^<]*)</g)].map((m) => m[1]);

describe("las pestañas", () => {
  it("dibujan la barra con su nombre en es y en en, y solo el área abierta", () => {
    for (const language of ["es", "en"] as const) {
      const problems: string[] = [];
      const html = render(TABS, undefined, language, problems);
      expect(problems).toEqual([]);
      expect(html).toContain(`aria-label="${language === "es" ? "Pestañas" : "Tabs"}"`);
      expect(html.match(/role="tab"/g)).toHaveLength(2);
      expect(html.match(/role="tabpanel"/g)).toHaveLength(2);
      expect(selected(html)).toEqual(["Resumen"]);
      expect(html).toContain("área resumen");
      expect(html).not.toContain("área detalle");
    }
  });

  it("solo una pestaña entra en el orden del Tab", () => {
    const html = render(TABS);
    const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map((m) => m[0]);
    expect(tabs.filter((tag) => tag.includes('tabindex="0"'))).toHaveLength(1);
    expect(tabs.filter((tag) => tag.includes('tabindex="-1"'))).toHaveLength(1);
  });

  it("el nombre de una pestaña con HTML se ve como letras", () => {
    const html = render(TABS);
    expect(html).toContain("&lt;img src=&quot;x&quot; onerror=&quot;alert(1)&quot;&gt;");
    expect(html).not.toMatch(/<img/);
  });

  it("con una variable, abre la pestaña que dice la variable", () => {
    expect(selected(render(TABS, bound("detalle")))).toHaveLength(1);
    expect(render(TABS, bound("detalle"))).toContain("área detalle");
    expect(render(TABS, bound("detalle", "choice"))).toContain("área detalle");
    // A value that is not a tab, or a variable that is not text, opens the first.
    expect(selected(render(TABS, bound("otra")))).toEqual(["Resumen"]);
    expect(render(TABS, bound(null))).toContain("área resumen");
    expect(render(TABS, bound("detalle", "number"))).toContain("área resumen");
  });

  it("un valor hostil en la dirección (`?v.vista=`) abre la primera y no se dibuja", () => {
    // The open tab arrives from the page address: anyone can write it.
    const hostile = '"><img src=x onerror=alert(1)>';
    const html = render(TABS, bound(hostile));
    expect(selected(html)).toEqual(["Resumen"]);
    expect(html).toContain("área resumen");
    expect(html).not.toMatch(/<img/);
    expect(html).not.toContain("onerror=alert(1)");
  });

  it("puts on its line the controls it is lent, and only if it is lent any (ADR 0421)", () => {
    const html = render(TABS, undefined, "es", [], <i>Período</i>);
    expect(html.indexOf("<i>Período</i>")).toBeGreaterThan(html.lastIndexOf('role="tab"'));
    expect(html.indexOf("<i>Período</i>")).toBeLessThan(html.indexOf('role="tabpanel"'));
    expect(widget.versions[1]?.controlsBeside).toBe(true);
  });

  it("fijas al desplazarse solo si se pide", () => {
    expect(render(TABS)).not.toContain("sticky");
    expect(render({ ...TABS, sticky: true })).toMatch(
      // Below the app's fixed header, when there is one.
      /class="[^"]*sticky top-\[var\(--mx-sticky-top,0px\)\]/,
    );
  });
});

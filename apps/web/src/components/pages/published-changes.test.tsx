/** The lines of the changes, seen as server HTML in both languages. Everything is made up. */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PageChanges } from "@/lib/page-editor/changes";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { ChangeLines } from "./published-changes";

const widget = (id: string, title: string | null) => ({
  id,
  title,
  widgetType: "made-up",
  change: "changed" as const,
  parts: ["title", "place"] as const,
});

const changes: PageChanges = {
  page: ["title", "settings"],
  widgets: [widget("first", "Apples"), widget("second", "Apples"), widget("third", null)],
  named: [
    { kind: "dataset", name: "sales", ref: "d1", change: "added" },
    { kind: "model", name: "gone", ref: "not-readable", change: "removed" },
    { kind: "variable", name: "fruit", ref: null, change: "changed" },
  ],
  reordered: true,
};

const render = (locale: "es" | "en") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "es" ? es : en} timeZone="Etc/UTC">
      <ChangeLines
        changes={changes}
        widgets={[]}
        datasets={[{ id: "d1", name: "Harvest", columns: [] } as never]}
        models={[]}
      />
    </NextIntlClientProvider>,
  );

describe("the lines of what publishing would change", () => {
  it("name each thing, and tell apart two widgets called the same", () => {
    const html = render("en");
    for (const line of [
      "The page changes its title and settings.",
      "Changed: Apples (first) (title and position or size)",
      "Changed: Apples (second) (title and position or size)",
      "Changed: made-up (title and position or size)",
      "New dataset on the page: Harvest",
      "The page no longer uses the data model gone",
      "Changed filter value: fruit",
      "The widgets come in another order in the code.",
    ]) {
      expect(html).toContain(line);
    }
  });

  it("says them in Spanish too", () => {
    const html = render("es");
    expect(html).toContain("La página cambia el título y los ajustes.");
    expect(html).toContain("Cambia: Apples (first) (título y posición o tamaño)");
  });
});

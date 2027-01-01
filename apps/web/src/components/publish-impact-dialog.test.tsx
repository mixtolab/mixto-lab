/** What is said before publishing something others use (ADR 0358). */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { impactMatters, type PublishImpactDto } from "@/lib/publish-impact";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import { Impact } from "./publish-impact-dialog";

const NOTHING: PublishImpactDto = { complete: true, broken: [], readers: [] };
const TABLE = { es: "Tabla", en: "Table" };
const drawn = (impact: Partial<PublishImpactDto>, locale: "es" | "en" = "es") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "es" ? es : en} timeZone="Etc/UTC">
      <Impact slug="lab" impact={{ ...NOTHING, ...impact }} />
    </NextIntlClientProvider>,
  );

describe("what stops working on publishing", () => {
  it("is only said when there is something to say", () => {
    expect(impactMatters(NOTHING)).toBe(false);
    // Not having been able to look is not the same as nothing breaking.
    expect(impactMatters({ ...NOTHING, complete: false })).toBe(true);
    expect(impactMatters({ ...NOTHING, readers: [{ id: "a", name: "A" }] })).toBe(true);
  });

  it("names each piece with what it lacks, and leads to where it is", () => {
    const broken: PublishImpactDto["broken"] = [
      {
        kind: "page",
        id: "p1",
        name: "Board",
        pieces: [
          { title: "Heat by day", type: TABLE, missing: ["warmth", "rain"] },
          { title: null, type: TABLE, missing: [] },
        ],
      },
      {
        kind: "data_model",
        id: "m1",
        name: "Weather",
        pieces: [{ title: "Warmth", type: null, missing: ["warmth"] }],
      },
    ];
    const html = drawn({ broken });
    expect(html).toContain('href="/w/lab/pages/p1"');
    expect(html).toContain('href="/w/lab/models/m1"');
    expect(html).toContain("Heat by day");
    expect(html).toContain("falta warmth, rain");
    // Without a title, a widget is known by what it is, in the language of whoever reads.
    expect(html).toContain("Tabla");
    expect(drawn({ broken }, "en")).toContain("Table");
    expect(html).toContain(es.publishImpact.noLongerFits);
    expect(html).not.toContain(es.publishImpact.incomplete);
  });

  it("counts what whoever publishes cannot see, without linking to it", () => {
    const hidden = { kind: "page" as const, id: "", name: "", pieces: [] };
    const html = drawn({ broken: [hidden, hidden], readers: [{ id: "", name: "" }] });
    expect(html).toContain("2 cosas más que no puedes ver");
    expect(html).toContain(es.publishImpact.someDataset);
    expect(html).not.toContain("href=");
  });

  it("says when not everything could be looked at", () => {
    expect(drawn({ complete: false })).toContain(es.publishImpact.incomplete);
  });
});

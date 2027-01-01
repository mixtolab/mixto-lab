/** What whoever only connects sources sees of the data (ADR 0389), as the server draws it. */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PlaceSource } from "@/lib/data-place/place";
import es from "../../../messages/es.json";
import { SourceList } from "./source-list";

const source = (name: string, rest: Partial<PlaceSource> = {}): PlaceSource => ({
  id: name,
  name,
  kind: "PostgreSQL",
  family: "sql",
  icon: null,
  installed: true,
  test: null,
  ...rest,
});
const drawn = (sources: readonly PlaceSource[]) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
      <SourceList slug="huerto" sources={sources} now="2026-03-05T12:00:00Z" />
    </NextIntlClientProvider>,
  );

describe("the sources, for whoever only connects them", () => {
  it("leads to each one and says how it answered", () => {
    const html = drawn([
      source("Archivo"),
      source("Bodega", { test: { at: "2026-03-05T11:00:00Z", ok: false } }),
      source("Huerto", { installed: false, test: { at: "2026-03-05T11:59:30Z", ok: true } }),
    ]);
    for (const text of [
      "/w/huerto/connections/Archivo",
      es.data.neverTested,
      "no respondió hace 1 hora",
      "respondió recién",
      "PostgreSQL, conector no instalado",
      "/w/huerto/connections/new",
    ]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("/datasets");
    // The content policy would block it.
    expect(html).not.toContain("style=");
  });

  it("says what will be there while there is none", () => {
    expect(drawn([])).toContain(es.data.noSources);
  });
});

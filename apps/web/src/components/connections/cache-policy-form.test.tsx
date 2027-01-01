/**
 * The default cache policy of the connection, seen as server HTML (task 31 of F1): before reading it, it says
 * it is loading, in both languages. What happens on choosing and saving is covered by the walkthrough
 * `e2e/editor-catalogo-y-cache-conexion.spec.ts`, and the service, `cache-settings.test.ts`.
 */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CacheSettingsDto } from "@/lib/cache-api";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { ConnectionCachePolicyForm } from "./cache-policy-form";

const INITIAL = {
  own: null,
  installation: { kind: "none" as const },
  effective: { policy: { kind: "none" as const }, source: "installation" as const },
};

const render = (locale: "es" | "en", initial: CacheSettingsDto = INITIAL) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "es" ? es : en}>
      <ConnectionCachePolicyForm slug="espacio" connectionId="c1" initial={initial} />
    </NextIntlClientProvider>,
  );

describe("cada cuánto se vuelve a leer lo de una conexión", () => {
  it("dice para qué vale y cada cuánto se lee hoy, y quién lo dice, en español", () => {
    const html = render("es");
    expect(html).toContain("Cada cuánto se vuelve a leer");
    expect(html).toContain("que no dicen lo suyo");
    expect(html).toContain("Rige hoy");
    expect(html).toContain("en vivo");
    expect(html).toContain("lo dice la instalación");
    // Without its own the form starts from what the installation says.
    expect(html).toContain('<option value="inherit" selected="">Como dice la instalación</option>');
  });

  it("con lo suyo dice que lo dice la conexión y parte de ahí", () => {
    const html = render("es", {
      own: { kind: "duration", seconds: 600 },
      installation: { kind: "none" },
      effective: { policy: { kind: "duration", seconds: 600 }, source: "connection" },
    });
    expect(html).toContain("cada 10 minutos");
    expect(html).toContain("lo dice esta conexión");
    expect(html).toContain('<option value="duration" selected="">');
    expect(html).toContain('value="10"');
  });

  it("y en inglés", () => {
    const html = render("en");
    expect(html).toContain("How often it is read again");
    expect(html).toContain("that do not say their own");
    expect(html).toContain("Applies today");
    expect(html).toContain("the installation says so");
  });

  it("no escribe ningún color: salen del tema", () => {
    expect(render("es")).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
  });
});

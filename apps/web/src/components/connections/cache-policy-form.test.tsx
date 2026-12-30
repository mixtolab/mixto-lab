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

describe("la política por defecto de la conexión", () => {
  it("dice qué es y cuál rige hoy, de dónde sale, en español", () => {
    const html = render("es");
    expect(html).toContain("Política por defecto");
    expect(html).toContain("que no eligieron su propia política");
    expect(html).toContain("Rige hoy en esta conexión");
    expect(html).toContain("sin caché");
    expect(html).toContain("la de la instalación");
    // Without its own policy the form starts from "use that of the installation".
    expect(html).toContain(
      '<option value="inherit" selected="">Usar la de la instalación</option>',
    );
  });

  it("con política propia dice que es la de la conexión y parte de ella", () => {
    const html = render("es", {
      own: { kind: "duration", seconds: 600 },
      installation: { kind: "none" },
      effective: { policy: { kind: "duration", seconds: 600 }, source: "connection" },
    });
    expect(html).toContain("vale 10 minutos");
    expect(html).toContain("la de esta conexión");
    expect(html).toContain('<option value="duration" selected="">');
    expect(html).toContain('value="10"');
  });

  it("y en inglés", () => {
    const html = render("en");
    expect(html).toContain("Default policy");
    expect(html).toContain("did not choose their own policy");
    expect(html).toContain("Applies today to this connection");
    expect(html).toContain("the installation&#x27;s");
  });

  it("no escribe ningún color: salen del tema", () => {
    expect(render("es")).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
  });
});

/**
 * El armazón se adapta (D3): barra lateral en escritorio y tableta, barra superior e inferior en
 * teléfono, y solo las secciones que el rol permite. Se revisa el HTML que sale del servidor.
 */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildNav } from "@/lib/nav";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { AppShell } from "./app-shell";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/huerto-norte",
  useRouter: () => ({ refresh: () => undefined }),
}));
vi.mock("@/app/actions/preferences", () => ({
  setModeAction: async () => undefined,
  setLocaleAction: async () => undefined,
}));

function render(options: { canSettings: boolean; collapsed?: boolean; locale?: "es" | "en" }) {
  const locale = options.locale ?? "es";
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "es" ? es : en} timeZone="Etc/UTC">
      <AppShell
        workspace={{ slug: "huerto-norte", name: "Huerto Norte" }}
        workspaces={[
          { slug: "huerto-norte", name: "Huerto Norte" },
          { slug: "taller-sur", name: "Taller Sur" },
        ]}
        viewer={{ name: "Ana Prueba", email: "ana@ejemplo.test" }}
        nav={buildNav("huerto-norte", () => options.canSettings)}
        pages={[{ slug: "cosecha", name: "Cosecha del mes" }]}
        createActions={[{ id: "dataset", href: "/w/huerto-norte/datasets/new" }]}
        mode="system"
        initiallyCollapsed={options.collapsed ?? false}
        secureCookies={false}
        accountHref="/account?from=%2Fw%2Fhuerto-norte"
      >
        <p data-testid="contenido" />
      </AppShell>
    </NextIntlClientProvider>,
  );
}

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("armazón", () => {
  it("tiene barra lateral (tableta y escritorio) y barras superior e inferior (teléfono)", () => {
    const html = render({ canSettings: true });
    expect(html).toMatch(/<aside[^>]*class="[^"]*hidden[^"]*md:flex/);
    expect(html).toMatch(/<header[^>]*class="[^"]*md:hidden/);
    expect(count(html, 'aria-label="Navegación principal"')).toBe(2);
    expect(html).toContain('id="content"');
    expect(html).toContain('data-testid="contenido"');
  });

  it("muestra ajustes solo a quien tiene permiso", () => {
    // The sidebar links them; the phone keeps them behind «More».
    expect(count(render({ canSettings: true }), 'href="/w/huerto-norte/settings"')).toBe(1);
    expect(render({ canSettings: false })).not.toContain("/settings");
  });

  it("marca la sección actual", () => {
    const html = render({ canSettings: true });
    const current = html.match(/<a[^>]*aria-current="page"[^>]*>/g) ?? [];
    expect(current).toHaveLength(2);
    for (const tag of current) expect(tag).toContain('href="/w/huerto-norte"');
  });

  it("plegada, la barra lateral deja los textos solo para lectores de pantalla", () => {
    const open = render({ canSettings: true });
    const folded = render({ canSettings: true, collapsed: true });
    expect(open).toMatch(/<aside[^>]*lg:w-63/);
    expect(folded).not.toMatch(/<aside[^>]*lg:w-63/);
    expect(folded).toMatch(/<span class="sr-only">Inicio<\/span>/);
  });

  it("agrupa las secciones y lista las páginas publicadas", () => {
    const html = render({ canSettings: true });
    expect(html).toContain(">Datos<");
    expect(html).toContain('href="/w/huerto-norte/p/cosecha"');
  });

  it("en el encabezado tiene el buscador y «Nuevo»", () => {
    const html = render({ canSettings: true });
    expect(html).toContain("Buscar o ir a…");
    expect(html).toContain('aria-label="Nuevo"');
  });

  it("sale en el idioma elegido", () => {
    const html = render({ canSettings: true, locale: "en" });
    expect(html).toContain('aria-label="Main navigation"');
    expect(html).toContain(">Home<");
    expect(html).not.toContain("Inicio");
  });

  it("the phone bar holds four places: home, pages, data and more (ADR 0296)", () => {
    const bar = (canSettings: boolean) => {
      const html = render({ canSettings });
      return html.slice(html.lastIndexOf("<nav "));
    };
    const full = bar(true);
    expect(count(full, "<li ")).toBe(4);
    expect(full).toContain('aria-label="Datos"');
    expect(full).toContain('aria-label="Más"');
    // Without permissions only home is left, with no empty menus.
    const least = bar(false);
    expect(count(least, "<li ")).toBe(1);
    expect(least).not.toContain("aria-haspopup");
  });
});

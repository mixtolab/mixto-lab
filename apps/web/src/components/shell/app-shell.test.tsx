/**
 * The frame adapts (D3): sidebar on desktop and tablet, top and bottom bar on phone, and only the
 * sections the role allows. The HTML that comes from the server is checked.
 */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PageBar } from "@/components/viewer/page-bar";
import { buildNav } from "@/lib/nav";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { AppShell } from "./app-shell";
import { ShellOfferProvider } from "./shell-tools";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/huerto-norte",
  useRouter: () => ({ refresh: () => undefined }),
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
        initiallyCollapsed={options.collapsed ?? false}
        secureCookies={false}
        accountHref="/w/huerto-norte/settings/account"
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

  it("links Settings for everybody, in the sidebar and in the phone's bar (ADR 0382)", () => {
    for (const canSettings of [true, false]) {
      const html = render({ canSettings });
      const bar = html.slice(html.lastIndexOf("<nav "));
      expect(count(html, 'href="/w/huerto-norte/settings"')).toBe(2);
      expect(count(bar, 'href="/w/huerto-norte/settings"')).toBe(1);
    }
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
    expect(open).toMatch(/<aside[^>]*lg:w-54/);
    expect(folded).not.toMatch(/<aside[^>]*lg:w-54/);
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

  it("lends its tools to a screen that brings its own bar (ADR 0421)", () => {
    const own = renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
        <ShellOfferProvider
          offer={{ home: "/w/huerto-norte", actions: [], onSearch: () => undefined, mac: false }}
        >
          <PageBar title="Cosecha del mes" status="Este mes" reset={null} actions={<b>Editar</b>} />
        </ShellOfferProvider>
      </NextIntlClientProvider>,
    );
    expect(own).toContain('href="/w/huerto-norte"');
    expect(own).toContain("Buscar o ir a…");
    expect(own).toMatch(/<h1[^>]*><span[^>]*>Cosecha del mes<\/span><\/h1>/);
    expect(own).toContain("Este mes");
    expect(own).toContain("<b>Editar</b>");
    // Outside a workspace there is nothing to search nor a place to go back to.
    const alone = renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
        <PageBar title="Cosecha del mes" status={null} reset={null} />
      </NextIntlClientProvider>,
    );
    expect(alone).not.toContain("<button");
    expect(alone).not.toContain("<a ");
  });

  it("sale en el idioma elegido", () => {
    const html = render({ canSettings: true, locale: "en" });
    expect(html).toContain('aria-label="Main navigation"');
    expect(html).toContain(">Home<");
    expect(html).not.toContain("Inicio");
  });

  it("the phone bar holds four places: home, pages, data and Settings (ADR 0382)", () => {
    const bar = (canSettings: boolean) => {
      const html = render({ canSettings });
      return html.slice(html.lastIndexOf("<nav "));
    };
    const full = bar(true);
    expect(count(full, "<li ")).toBe(4);
    expect(full).toContain('href="/w/huerto-norte/data"');
    expect(full).toContain('href="/w/huerto-norte/settings"');
    expect(full).not.toContain("aria-haspopup");
    // Without permissions only home and Settings are left.
    const least = bar(false);
    expect(count(least, "<li ")).toBe(2);
    expect(least).not.toContain("aria-haspopup");
  });
});

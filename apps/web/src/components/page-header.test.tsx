import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FormPanel } from "./form-panel";
import { PageHeader } from "./page-header";

describe("la cabecera de una pantalla", () => {
  it("sin vuelta no deja un enlace vacío", () => {
    const html = renderToStaticMarkup(<PageHeader title="Pedidos" />);
    expect(html).toContain("Pedidos</h1>");
    expect(html).not.toContain("<a ");
  });

  it("con vuelta, el enlace lleva a la dirección pedida y va antes del título", () => {
    const html = renderToStaticMarkup(
      <PageHeader title="Pedidos" back={{ href: "/w/prueba/datasets", label: "Todos" }} />,
    );
    expect(html).toContain('href="/w/prueba/datasets"');
    expect(html.indexOf("Todos")).toBeLessThan(html.indexOf("<h1"));
  });
});

describe("la tarjeta de un ajuste", () => {
  it("no es una región con nombre, salvo que se pida", () => {
    const sin = renderToStaticMarkup(<FormPanel title="Clave">x</FormPanel>);
    expect(sin).not.toContain("aria-label");
    const con = renderToStaticMarkup(
      <FormPanel title="Clave" titleId="clave">
        x
      </FormPanel>,
    );
    expect(con).toContain('aria-labelledby="clave"');
    expect(con).toContain('id="clave"');
  });
});

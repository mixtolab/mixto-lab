import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { filterQuery, ListToolbar } from "./list-toolbar";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/w/uno/datasets",
}));

describe("la barra de una lista", () => {
  it("lleva a la dirección solo lo que filtra", () => {
    expect(filterQuery({ search: "", folder: "  " })).toBe("");
    expect(filterQuery({ search: "venta & costo", folder: "" })).toBe("?search=venta+%26+costo");
    expect(filterQuery({ search: "a", folder: "mensual/ventas" })).toBe(
      "?search=a&folder=mensual%2Fventas",
    );
  });

  it("dibuja el buscador y los selectores en un formulario, sin botón de buscar", () => {
    const html = renderToStaticMarkup(
      <ListToolbar
        search={{ name: "search", label: "Buscar", value: "sartén" }}
        selects={[
          {
            name: "folder",
            label: "Carpeta",
            value: "b",
            options: [
              { value: "", label: "Todas" },
              { value: "b", label: "Bodega" },
            ],
          },
        ]}
      />,
    );
    expect(html).toMatch(/<form[^>]*method="get"/);
    expect(html).toMatch(/<input[^>]*type="search"[^>]*aria-label="Buscar"/);
    expect(html).toContain('value="sartén"');
    // A button that says what is chosen, without the browser selector, and the value to submit.
    expect(html).toMatch(/<button[^>]*aria-label="Carpeta: Bodega"/);
    expect(html).toMatch(/<input type="hidden" name="folder" value="b"/);
    expect(html).not.toContain("<select");
  });
});

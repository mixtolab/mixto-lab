import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DataStateKind } from "./catalog";
import { DataState } from "./data-state";

const draw = (kind: DataStateKind, fill?: boolean) =>
  renderToStaticMarkup(
    createElement(DataState, { kind, title: "Título", body: "Texto", ...(fill ? { fill } : {}) }),
  );

const SLOT = 'data-mx-state-slot=""';

describe("DataState con fill: el panel ocupa el hueco de su celda (ADR 0182)", () => {
  it("cada panel va en un hueco que no tiene contenido en el flujo", () => {
    for (const kind of ["loading", "empty", "error", "forbidden"] as const) {
      const html = draw(kind, true);
      // The placeholder slot opens before the panel and the panel goes inside, in absolute
      // position.
      expect(html.startsWith(`<div ${SLOT}`), kind).toBe(true);
      expect(html, kind).toContain("flex-1");
      expect(html, kind).toContain("basis-0");
      expect(html, kind).toMatch(/class="[^"]*\babsolute inset-0\b/);
    }
  });

  it("sin fill, el panel pide su alto como siempre", () => {
    for (const kind of ["loading", "empty", "error", "forbidden"] as const) {
      const html = draw(kind);
      expect(html, kind).not.toContain(SLOT);
      expect(html, kind).not.toContain("absolute");
    }
  });

  it("un aviso junto a los datos no es un panel: ignora fill y sigue en su línea", () => {
    for (const kind of ["truncated", "stale"] as const) {
      expect(draw(kind, true), kind).toBe(draw(kind));
      expect(draw(kind, true), kind).not.toContain(SLOT);
    }
  });

  it("el estado de error sigue anunciándose como alerta y el resto como estado", () => {
    expect(draw("error", true)).toContain('role="alert"');
    expect(draw("empty", true)).toContain('role="status"');
    expect(draw("loading", true)).toContain('role="status"');
  });
});

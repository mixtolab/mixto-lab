import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Bar, barShare, maxAbsOf } from "./bar";

describe("la barra de un valor (ADR 0191)", () => {
  it("mide contra el mayor del grupo, sin signo, con un decimal y sin pasarse de 100", () => {
    expect(barShare("50", 200)).toBe(25);
    expect(barShare("-200", 200)).toBe(100);
    expect(barShare("1", 3)).toBe(33.3);
    expect(barShare("900", 200)).toBe(100);
  });

  it("lo que no es número, o un grupo sin tamaño, no llena nada", () => {
    expect(barShare(null, 200)).toBe(0);
    expect(barShare("n/d", 200)).toBe(0);
    expect(barShare("5", 0)).toBe(0);
    expect(barShare("5", Number.NaN)).toBe(0);
  });

  it("el mayor del grupo salta lo que no es número y mira el tamaño, no el signo", () => {
    expect(maxAbsOf(["3", -8, null, "n/d", 5])).toBe(8);
    expect(maxAbsOf([])).toBe(0);
  });

  it("se dibuja con el color de la paleta y sin atributo style", () => {
    const html = renderToStaticMarkup(<Bar share={33.3} accent="chart2" className="h-1 w-full" />);
    expect(html).toContain('d="M0 0h33.3v1H0z"');
    expect(html).toContain("fill-chart-2");
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("style=");
  });
});

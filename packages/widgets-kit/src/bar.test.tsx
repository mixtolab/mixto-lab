import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Bar, barShare, GoalBar, maxAbsOf } from "./bar";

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

describe("the bar of a progress with room past its goal (ADR 0307)", () => {
  const draw = (progress: number, upTo = 1.25) =>
    renderToStaticMarkup(
      <GoalBar progress={progress} upTo={upTo} accent="chart1" className="h-2.5 w-24" />,
    );

  it("goes up to `upTo` times the goal and marks where the goal is", () => {
    const html = draw(1);
    expect(html).toContain('data-share="80"');
    expect(html).toContain('d="M0 5h80"');
    expect(html.match(/d="M80 0v10"/g)).toHaveLength(2);
    expect(html).not.toContain("style=");
  });

  it("stops at its end, draws nothing for nothing, and needs no mark without room", () => {
    expect(draw(9)).toContain('data-share="100"');
    expect(draw(-0.5)).toContain('data-share="0"');
    expect(draw(0)).not.toContain('data-enter="bar"');
    expect(draw(0.5, 1)).not.toContain("v10");
  });
});

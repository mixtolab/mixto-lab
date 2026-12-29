import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Delta } from "./delta";

const labels = { up: "Sube", down: "Baja", flat: "Sin cambio", missing: "Sin comparación" };
const tones = { good: "mejor", bad: "peor" };
const draw = (change: number | null, goodWhen: "up" | "down" | "neither") =>
  renderToStaticMarkup(
    <Delta
      change={change}
      text="+1,0 %"
      goodWhen={goodWhen}
      labels={labels}
      tones={tones}
      note="vs 10"
    />,
  );
const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("la variación", () => {
  it("dice con una palabra a la vista si es buena o mala, no solo con el color", () => {
    expect(plain(draw(0.01, "up"))).toBe("Sube +1,0 % mejor vs 10");
    expect(draw(0.01, "up")).toContain("text-trend-up");
    expect(plain(draw(0.01, "down"))).toBe("Sube +1,0 % peor vs 10");
    expect(draw(0.01, "down")).toContain("text-trend-down");
    expect(plain(draw(-0.01, "down"))).toBe("Baja +1,0 % mejor vs 10");
    // The word is not hidden: whoever does not tell colors apart sees it.
    expect(draw(0.01, "down")).toMatch(/<span class="text-caption font-regular"> peor<\/span>/);
  });

  it("does not repeat the word when the arrow already says it (ADR 0296)", () => {
    for (const html of [draw(0.01, "up"), draw(-0.01, "up")]) {
      expect(html).toMatch(/<span class="sr-only"> (mejor|peor)<\/span>/);
      expect(html).not.toContain('class="text-caption font-regular"');
    }
    // Going down is good here: the arrow alone would read the other way.
    expect(draw(-0.01, "down")).toMatch(/<span class="text-caption font-regular"> mejor<\/span>/);
  });

  it("con el período en curso va en gris y sin juicio, pero dice cuánto cambió", () => {
    const html = renderToStaticMarkup(
      <Delta
        change={-0.1}
        text="-10,0 %"
        goodWhen="up"
        labels={labels}
        tones={tones}
        note="vs 300"
        pending
      />,
    );
    expect(plain(html)).toBe("Baja -10,0 % vs 300");
    expect(html).toContain('data-tone="neutral"');
    expect(html).toContain("text-muted-foreground");
    expect(html).not.toContain("text-trend");
  });

  it("sin bueno ni malo, o sin cambio, no hay palabra ni color", () => {
    expect(plain(draw(0.01, "neither"))).toBe("Sube +1,0 % vs 10");
    expect(plain(draw(0, "up"))).toBe("Sin cambio +1,0 % vs 10");
    expect(draw(0, "up")).toContain('data-tone="neutral"');
    expect(plain(draw(null, "up"))).toBe("Sin comparación");
  });
});

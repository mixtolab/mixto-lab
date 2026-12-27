import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeltaBadge, deltaToneWord } from "./feedback";

const labels = { up: "Sube", down: "Baja", flat: "Sin cambio", missing: "Sin dato" };
const tones = { good: "mejor", bad: "peor" };
const draw = (
  change: number | null,
  goodWhen: "up" | "down" | "neither",
  decimals: number | null = null,
) =>
  renderToStaticMarkup(
    <DeltaBadge
      change={change}
      decimals={decimals}
      text="+1,0 %"
      goodWhen={goodWhen}
      labels={labels}
      tones={tones}
    />,
  );
const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("la insignia de variación", () => {
  it("dice con una palabra a la vista si la variación es buena o mala, no solo con el color", () => {
    // Con «bueno al bajar», una subida es mala: roja y, además, «peor» escrito en la píldora.
    expect(plain(draw(0.01, "down"))).toBe("Sube +1,0 % peor");
    expect(draw(0.01, "down")).toContain("text-danger");
    expect(plain(draw(0.01, "up"))).toBe("Sube +1,0 % mejor");
    expect(plain(draw(-0.01, "down"))).toBe("Baja +1,0 % mejor");
    // La palabra no está oculta: la ve quien no distingue los colores.
    expect(draw(0.01, "down")).toMatch(/<span class="font-regular"> peor<\/span>/);
  });

  it("sin bueno ni malo, o sin cambio, no hay palabra", () => {
    expect(plain(draw(0.01, "neither"))).toBe("Sube +1,0 %");
    expect(plain(draw(0, "up"))).toBe("Sin cambio +1,0 %");
    expect(plain(draw(null, "up"))).toBe("Sin dato");
  });

  it("decide con el porcentaje como se escribe: 0,04 % con un decimal es «sin cambio»", () => {
    // 0,0004 de fracción se escribe «0,0 %» con un decimal de porcentaje: ni flecha ni palabra.
    const html = draw(0.0004, "up", 1);
    expect(plain(html)).toBe("Sin cambio +1,0 %");
    expect(html).toContain('data-direction="flat"');
    expect(html).toContain('data-tone="neutral"');
    expect(draw(-0.0004, "down", 1)).toContain('data-direction="flat"');
    // Lo que sí se escribe distinto de cero conserva su dirección y su palabra.
    expect(plain(draw(0.0005, "up", 1))).toBe("Sube +1,0 % mejor");
    expect(plain(draw(-0.0005, "up", 1))).toBe("Baja +1,0 % peor");
    // Sin decimales fijos (el texto trae todos los suyos), no se redondea nada.
    expect(draw(0.0004, "up", null)).toContain('data-direction="up"');
  });

  it("qué palabra le toca a cada tono, en un solo lugar (también la usa la variación de los widgets)", () => {
    expect(deltaToneWord("success")).toBe("good");
    expect(deltaToneWord("danger")).toBe("bad");
    const none = (["neutral", "primary", "warning"] as const).map(deltaToneWord);
    expect(none).toEqual([null, null, null]);
  });
});

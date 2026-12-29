import { describe, expect, it } from "vitest";
import { arcPath, TRACK_PATH } from "./arc";

describe("el arco del medidor", () => {
  it("sin avance no hay trazo, y lo que se pasa de los extremos se recorta", () => {
    expect(arcPath(0)).toBe("");
    expect(arcPath(-3)).toBe("");
    expect(arcPath(7)).toBe(TRACK_PATH);
  });

  it("llega a donde dice: un cuarto sube a la mitad de la altura, la mitad, a la cima", () => {
    expect(arcPath(0.25)).toBe("M0 50 A50 50 0 0 1 14.64 14.64");
    expect(arcPath(0.5)).toBe("M0 50 A50 50 0 0 1 50 0");
    // Past the middle it is still the short arc: it never passes 180°.
    expect(arcPath(0.75)).toBe("M0 50 A50 50 0 0 1 85.36 14.64");
    expect(TRACK_PATH).toBe("M0 50 A50 50 0 0 1 100 50");
  });

  it("el trazo mide lo que dice: la cuerda del arco es la de su ángulo y el arco nunca es el largo", () => {
    for (const fraction of [0.1, 0.3, 0.5, 0.7, 0.9, 1]) {
      const found = /^M([\d.]+) ([\d.]+) A50 50 0 (\d) 1 ([\d.]+) ([\d.]+)$/.exec(
        arcPath(fraction),
      );
      expect(found).not.toBeNull();
      const [, x0, y0, large, x1, y1] = (found ?? []).map(Number);
      // The arc spans `fraction` × 180°: its chord is 2·r·sin(angle / 2).
      const chord = Math.hypot((x1 ?? 0) - (x0 ?? 0), (y1 ?? 0) - (y0 ?? 0));
      expect(chord).toBeCloseTo(2 * 50 * Math.sin((fraction * Math.PI) / 2), 1);
      expect(large).toBe(0);
    }
  });
});

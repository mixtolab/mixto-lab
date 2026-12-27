import { describe, expect, it } from "vitest";
import { deltaDirection, deltaTone } from "./feedback";
import { pageRange } from "./page-range";
import { nextTab } from "./tabs-keys";

describe("a qué pestaña lleva una tecla", () => {
  const enabled = [true, false, true, true];
  it("las flechas dan la vuelta y saltan las deshabilitadas", () => {
    expect(nextTab("ArrowRight", 0, enabled)).toBe(2);
    expect(nextTab("ArrowRight", 3, enabled)).toBe(0);
    expect(nextTab("ArrowLeft", 0, enabled)).toBe(3);
    expect(nextTab("ArrowLeft", 2, enabled)).toBe(0);
  });
  it("Inicio y Fin van a la primera y la última que se pueden elegir", () => {
    expect(nextTab("Home", 2, [false, true, true])).toBe(1);
    expect(nextTab("End", 0, [true, true, false])).toBe(1);
  });
  it("otra tecla, o nada que elegir, no mueve", () => {
    expect(nextTab("Enter", 0, enabled)).toBeNull();
    expect(nextTab("ArrowRight", 0, [])).toBeNull();
    expect(nextTab("ArrowRight", 0, [false, false])).toBeNull();
  });
});

describe("la página que se muestra", () => {
  it("lo que está fuera de rango se acerca, y sin datos hay una", () => {
    expect(pageRange(9, 4)).toEqual({ page: 4, pageCount: 4 });
    expect(pageRange(0, 4)).toEqual({ page: 1, pageCount: 4 });
    expect(pageRange(3, 0)).toEqual({ page: 1, pageCount: 1 });
    expect(pageRange(Number.NaN, Number.NaN)).toEqual({ page: 1, pageCount: 1 });
    expect(pageRange(2.7, 4)).toEqual({ page: 2, pageCount: 4 });
  });
});

describe("la insignia de variación", () => {
  it("sin número finito no hay dirección", () => {
    expect([2, -2, 0, null, Number.NaN, Number.POSITIVE_INFINITY].map(deltaDirection)).toEqual([
      "up",
      "down",
      "flat",
      "missing",
      "missing",
      "missing",
    ]);
  });
  it("el color depende de qué es bueno para la cifra", () => {
    expect(deltaTone("up", "up")).toBe("success");
    expect(deltaTone("up", "down")).toBe("danger");
    expect(deltaTone("down", "down")).toBe("success");
    expect(deltaTone("down", "up")).toBe("danger");
    expect(deltaTone("up", "neither")).toBe("neutral");
    expect(deltaTone("flat", "up")).toBe("neutral");
    expect(deltaTone("missing", "up")).toBe("neutral");
  });
});

import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { readOptions } from "./options";

const schema = widget.versions[1]?.options;

describe("las opciones de las pestañas", () => {
  it("la lectura del navegador da lo mismo que el esquema", () => {
    expect(schema).toBeDefined();
    for (const given of [
      { tabs: [{ id: "a", label: "A" }] },
      {
        tabs: [
          { id: "a", label: "A" },
          { id: "b_2", label: "<b>B</b>" },
        ],
        sticky: true,
      },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
  });

  it("el esquema rechaza identificadores que no son nombres, pestañas vacías y claves de más", () => {
    for (const given of [
      { tabs: [] },
      { tabs: [{ id: "con espacio", label: "A" }] },
      { tabs: [{ id: "<script>", label: "A" }] },
      { tabs: [{ id: "a", label: "" }] },
      { tabs: [{ id: "a", label: "A", onclick: "alert(1)" }] },
      { tabs: [{ id: "a", label: "A" }], sticky: "sí" },
    ]) {
      expect(schema?.safeParse(given).success, JSON.stringify(given)).toBe(false);
    }
  });

  it("la lectura descarta lo que no sirve y no repite una pestaña", () => {
    expect(readOptions(null)).toEqual({ tabs: [], sticky: false });
    expect(
      readOptions({
        tabs: [
          { id: "a", label: "A" },
          { id: "a", label: "otra" },
          { id: 3, label: "B" },
          { id: "c" },
        ],
        sticky: 1,
      }),
    ).toEqual({ tabs: [{ id: "a", label: "A" }], sticky: false });
  });
});

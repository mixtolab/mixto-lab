import { describe, expect, it } from "vitest";
import { foundAt, plainText } from "./plain-text";

const piece = (text: string, wanted: string) => {
  const at = foundAt(text, plainText(wanted));
  return at === null ? null : text.slice(...at);
};

describe("what is searched inside of a text", () => {
  it("is found as it is written, with its accents and capitals", () => {
    expect(piece("Árboles del parque", "arbol")).toBe("Árbol");
    expect(piece("Red de estaciones", "ESTACIÓN")).toBe("estacion");
    expect(piece("Red de estaciones", "lluvia")).toBeNull();
    expect(piece("Año de medición", "medicion")).toBe("medición");
  });

  it("is found the same if the accent goes apart from its letter", () => {
    expect(piece("Mediciо\u0301n Lluvia", "lluvia")).toBe("Lluvia");
    expect(piece("cafe\u0301 solo", "solo")).toBe("solo");
  });

  it("is nothing with nothing to search", () => {
    expect(foundAt("Lluvia", "")).toBeNull();
  });
});

import { SourceError } from "@mixto/connectors";
import { CLIMBING_NAMES } from "@mixto/source-kit/testing/climbing-names";
import { describe, expect, it } from "vitest";
import { encodePart, MAX_NAME_BYTES, nameParts } from "./paths";

function rejected(text: string): boolean {
  try {
    nameParts(text, "name of the file");
  } catch (error) {
    return error instanceof SourceError && error.errorClass === "configuration";
  }
  return false;
}

describe("el nombre de un archivo dentro del lugar elegido", () => {
  it("se parte por /", () => {
    expect(nameParts("ventas.csv", "f")).toEqual(["ventas.csv"]);
    expect(nameParts("2031/marzo/ventas final.csv", "f")).toEqual([
      "2031",
      "marzo",
      "ventas final.csv",
    ]);
    // Un nombre con puntos que no son una parte entera es un nombre más.
    expect(nameParts("..ventas..csv", "f")).toEqual(["..ventas..csv"]);
  });

  it("rechaza lo que podría salir del lugar o leerse de dos maneras", () => {
    for (const text of [
      "",
      "..",
      ".",
      "../ventas.csv",
      "a/../../ventas.csv",
      "a/./ventas.csv",
      "/ventas.csv",
      "a//ventas.csv",
      "a/",
      "a\\ventas.csv",
      "ventas\u0000.csv",
      "ventas\n.csv",
      "ventas .csv",
      "ventas\u007f.csv",
      "x".repeat(MAX_NAME_BYTES + 1),
      // El largo se cuenta en bytes: cada "ñ" ocupa dos.
      "ñ".repeat(MAX_NAME_BYTES / 2 + 1),
    ]) {
      expect(rejected(text), JSON.stringify(text.slice(0, 40))).toBe(true);
    }
  });
});

describe("un nombre codificado no sube de carpeta", () => {
  // El pedido lleva el nombre codificado una vez (`%252F`): un servidor que decodifique dos veces
  // antes de resolver los puntos serviría un archivo de fuera de la carpeta.
  it.each(CLIMBING_NAMES)("%s se rechaza", (name) => {
    expect(rejected(name)).toBe(true);
  });

  it("acepta lo que no puede subir", () => {
    for (const name of [
      "a%2Fb.csv",
      "ventas 100%.csv",
      "caf%C3%A9.csv",
      "..ventas..csv",
      "%2Eoculto.csv",
      "informe%2E2031.csv",
    ]) {
      expect(rejected(name), name).toBe(false);
    }
  });
});

describe("codificar una parte de una ruta", () => {
  it("deja solo lo que no se reserva, y el resto en %XX con mayúscula", () => {
    expect(encodePart("ventas final (2031)!*'.csv")).toBe(
      "ventas%20final%20%282031%29%21%2A%27.csv",
    );
    expect(encodePart("a/b")).toBe("a%2Fb");
    expect(encodePart("ñ")).toBe("%C3%B1");
    expect(encodePart("-._~")).toBe("-._~");
  });
});

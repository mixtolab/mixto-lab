/**
 * What notes the scripts of a walkthrough (`e2e/guiones.ts`). If the browser discards a script on
 * navigating, reading it fails: that can only take down whoever asks for the scripts. The browser
 * is fake: what is tested is what happens with the read that fails.
 */
import { setImmediate } from "node:timers/promises";
import type { Page, Response } from "@playwright/test";
import { describe, expect, it } from "vitest";
import { anotarGuiones } from "../e2e/guiones";

function navegador() {
  let oye: (respuesta: Response) => void = () => {};
  const page = {
    on: (_evento: "response", escucha: (respuesta: Response) => void) => {
      oye = escucha;
    },
  };
  const llega = (url: string, text: () => Promise<string>, tipo = "script") => {
    const respuesta = { url: () => url, text, request: () => ({ resourceType: () => tipo }) };
    oye(respuesta as unknown as Response);
  };
  return { page: page as unknown as Page, llega };
}

const descartado = () => Promise.reject(new Error("No resource with given identifier found"));

describe("anotar los guiones de un recorrido", () => {
  it("da cada guion con su texto y deja fuera lo que no lo es", async () => {
    const { page, llega } = navegador();
    const guiones = anotarGuiones(page);
    llega("/a.js", async () => "uno");
    llega("/foto.png", async () => "otro", "image");
    llega("/b.js", async () => "dos");
    expect(await guiones()).toEqual([
      { url: "/a.js", texto: "uno" },
      { url: "/b.js", texto: "dos" },
    ]);
  });

  it("uno que no se pudo leer después de la última lectura no tumba la prueba", async () => {
    const sueltas: unknown[] = [];
    const anotar = (razon: unknown) => sueltas.push(razon);
    process.on("unhandledRejection", anotar);
    try {
      const { page, llega } = navegador();
      const guiones = anotarGuiones(page);
      llega("/a.js", async () => "uno");
      await guiones();
      llega("/descartado.js", descartado);
      // Node warns of an unhandled promise before the next turn of the event loop.
      await setImmediate();
      expect(sueltas).toEqual([]);
    } finally {
      process.off("unhandledRejection", anotar);
    }
  });

  it("quien pide los guiones se entera del que no se pudo leer, y cuál es", async () => {
    const { page, llega } = navegador();
    const guiones = anotarGuiones(page);
    llega("/descartado.js", descartado);
    await setImmediate();
    await expect(guiones()).rejects.toThrow("/descartado.js");
  });
});

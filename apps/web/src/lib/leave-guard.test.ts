import { describe, expect, it } from "vitest";
import { type ClickInfo, leavesPage } from "./leave-guard";

const click = (over: Partial<ClickInfo> = {}): ClickInfo => ({
  defaultPrevented: false,
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...over,
});
const link = (href: string, target = "", download = false) => ({ href, target, download });
const HERE = "https://app.example.test/w/demo/datasets/abc";

describe("salir de la pantalla por un enlace", () => {
  it("otra pantalla de la app, en la misma pestaña, es salir", () => {
    expect(leavesPage(click(), link("https://app.example.test/w/demo/datasets"), HERE)).toBe(true);
    expect(leavesPage(click(), link("/w/demo/settings"), HERE)).toBe(true);
    expect(leavesPage(click(), link(`${HERE}?pestana=2`), HERE)).toBe(true);
  });

  it("la misma pantalla o un ancla dentro de ella no es salir", () => {
    expect(leavesPage(click(), link(HERE), HERE)).toBe(false);
    expect(leavesPage(click(), link(`${HERE}#resultados`), HERE)).toBe(false);
  });

  it("lo que abre otra pestaña o descarga no es salir", () => {
    expect(leavesPage(click({ ctrlKey: true }), link("/w/demo/settings"), HERE)).toBe(false);
    expect(leavesPage(click({ metaKey: true }), link("/w/demo/settings"), HERE)).toBe(false);
    expect(leavesPage(click({ shiftKey: true }), link("/w/demo/settings"), HERE)).toBe(false);
    expect(leavesPage(click({ button: 1 }), link("/w/demo/settings"), HERE)).toBe(false);
    expect(leavesPage(click(), link("/w/demo/settings", "_blank"), HERE)).toBe(false);
    expect(leavesPage(click(), link("/w/demo/archivo", "", true), HERE)).toBe(false);
  });

  it("un clic que otro ya detuvo, o hacia otro sitio, no se pregunta aquí", () => {
    expect(leavesPage(click({ defaultPrevented: true }), link("/w/demo/settings"), HERE)).toBe(
      false,
    );
    expect(leavesPage(click(), link("https://otro.example.test/"), HERE)).toBe(false);
    expect(leavesPage(click(), link("http://[mal"), HERE)).toBe(false);
  });
});

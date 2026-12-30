/**
 * On changing a variable only the widgets whose data depends on it are asked again (ADR 0178). Here
 * each request is counted.
 */
import { describe, expect, it } from "vitest";
import { createDataController, type DataWidget } from "./data-controller";
import type { WidgetDataSource } from "./data-source";
import type { PageDataState } from "./data-state";
import type { WidgetDataRequest } from "./protocol";

const WIDGETS: readonly DataWidget[] = [
  { id: "ventas", uses: ["periodo"] },
  { id: "tiendas", uses: ["region"] },
  { id: "detalle", uses: ["periodo", "region"] },
  { id: "fijo", uses: [] },
];
const VALUES = { periodo: { kind: "relative", preset: "today" }, region: "Norte", modo: "a" };

/** A source that does not respond until told: it notes each request and its signal. */
function recording() {
  const calls: { request: WidgetDataRequest; signal: AbortSignal; end: () => void }[] = [];
  const source: WidgetDataSource = {
    load: (request, _onPart, signal) =>
      new Promise((resolve) => {
        const end = () => resolve(null);
        signal.addEventListener("abort", end);
        calls.push({ request, signal, end });
      }),
  };
  let state: PageDataState = {};
  const controller = createDataController({
    source,
    versionId: "v",
    variables: {},
    onChange: (next) => {
      state = next;
    },
  });
  return {
    controller,
    calls,
    asked: () => calls.map((c) => c.request.widgets),
    state: () => state,
  };
}

describe("recálculo selectivo", () => {
  it("al abrir pide todos en una petición, y al cambiar una variable solo los que la usan", () => {
    const { controller, calls, asked } = recording();
    controller.update(VALUES, WIDGETS);
    controller.update({ ...VALUES, region: "Sur" }, WIDGETS);
    expect(asked()).toEqual([
      ["ventas", "tiendas", "detalle", "fijo"],
      ["tiendas", "detalle"],
    ]);
    expect(calls[1]?.request.variables).toEqual({ ...VALUES, region: "Sur" });
  });

  it("los mismos valores, u otra variable que ningún widget usa, no piden nada", () => {
    const { controller, asked } = recording();
    controller.update(VALUES, WIDGETS);
    controller.update(
      structuredClone(VALUES),
      WIDGETS.map((w) => ({ ...w })),
    );
    controller.update({ ...VALUES, modo: "b" }, WIDGETS);
    expect(asked()).toHaveLength(1);
  });

  it("volver al valor anterior vuelve a pedir: lo que se ve es del valor intermedio", () => {
    const { controller, asked } = recording();
    controller.update(VALUES, WIDGETS);
    controller.update({ ...VALUES, region: "Sur" }, WIDGETS);
    controller.update(VALUES, WIDGETS);
    expect(asked().slice(1)).toEqual([
      ["tiendas", "detalle"],
      ["tiendas", "detalle"],
    ]);
  });

  it("de los que aparecen se pide el nuevo, y uno que vuelve sin cambios no se pide otra vez", () => {
    const { controller, asked } = recording();
    const first = WIDGETS.slice(0, 2);
    controller.update(VALUES, first);
    controller.update(VALUES, WIDGETS.slice(0, 3));
    controller.update(VALUES, first);
    controller.update(VALUES, WIDGETS.slice(0, 3));
    expect(asked()).toEqual([["ventas", "tiendas"], ["detalle"]]);
  });

  it("aborta la petición de la que ya nadie espera nada, y no las demás", () => {
    const { controller, calls } = recording();
    controller.update(VALUES, WIDGETS);
    controller.update({ ...VALUES, region: "Sur" }, WIDGETS);
    controller.update({ ...VALUES, region: "Este" }, WIDGETS);
    // The first still owns «ventas» and «fijo»; nobody expects anything from the second any more.
    expect(calls.map((c) => c.signal.aborted)).toEqual([false, true, false]);
  });

  it("con muchos cambios seguidos queda abierta a lo más una petición por widget", () => {
    const { controller, calls } = recording();
    for (let i = 0; i < 40; i += 1) controller.update({ ...VALUES, region: `r${i}` }, WIDGETS);
    expect(calls.filter((c) => !c.signal.aborted)).toHaveLength(2);
  });

  it("«Intentar de nuevo» pide con los últimos valores", () => {
    const { controller, calls } = recording();
    controller.update(VALUES, WIDGETS);
    controller.update({ ...VALUES, region: "Sur" }, WIDGETS);
    controller.request(["fijo"]);
    expect(calls.at(-1)?.request).toMatchObject({
      widgets: ["fijo"],
      variables: { region: "Sur" },
    });
  });
});

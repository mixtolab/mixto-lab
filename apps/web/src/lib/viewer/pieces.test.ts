import { breakpointScale, type Page } from "@mixto/core";
import type { ShapedResult } from "@mixto/query";
import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it, vi } from "vitest";
import { COMPONENT_LOAD_MS, createComponentLoader } from "../component-loader";
import { GRID_BREAKPOINTS, gridCss } from "./grid-css";
import { inReadingOrder } from "./reading-order";
import { defaultValues, visibleWidgets } from "./visibility";

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

describe("la grilla", () => {
  const widgets = [
    {
      id: "a",
      layout: { phone: box(0, 0, 12, 2), tablet: box(0, 0, 6, 2), desktop: box(0, 0, 3, 2) },
    },
  ];

  it("pone cada caja en su punto de quiebre, con los anchos del tema", () => {
    const css = gridCss(widgets);
    const [, phone, tablet, desktop] = css.split("\n");
    expect(phone).toContain('[data-mx-cell="a"]{grid-column:1/span 12;grid-row:1/span 2');
    expect(tablet).toMatch(new RegExp(`^@media \\(min-width:${breakpointScale.md}px\\).*1/span 6`));
    expect(desktop).toMatch(
      new RegExp(`^@media \\(min-width:${breakpointScale.lg}px\\).*1/span 3`),
    );
    expect(GRID_BREAKPOINTS).toEqual({ tablet: breakpointScale.md, desktop: breakpointScale.lg });
  });

  it("en un contenedor, los quiebres miran su ancho y pueden ser otros (la vista previa)", () => {
    const at = breakpointScale.sm;
    const [, , tablet, desktop] = gridCss(widgets, "previa", { tablet: at, desktop: at }).split(
      "\n",
    );
    expect(tablet).toMatch(new RegExp(`^@container previa \\(min-width:${at}px\\)`));
    expect(desktop).toMatch(new RegExp(`^@container previa \\(min-width:${at}px\\).*1/span 3`));
  });

  it("una celda sin tarjeta (un control) no toma el alto mínimo de su fila (ADR 0292)", () => {
    const layout = widgets[0]?.layout as never;
    const css = gridCss([
      { id: "tarjeta", layout },
      { id: "filtro", layout, frame: "bare" },
    ]);
    expect(css).toMatch(/\[data-mx-cell="tarjeta"\]\{[^}]*min-height/);
    expect(css).toMatch(/\[data-mx-cell="filtro"\]\{grid-column:1\/span 12;grid-row:1\/span 2\}/);
    expect(css).not.toMatch(/\[data-mx-cell="filtro"\]\{[^}]*min-height/);
  });

  it("leaves no empty row where the controls lent to a container were (ADR 0421)", () => {
    const at = (id: string, y: number, rest: object = {}) => ({
      id,
      layout: { phone: box(0, y, 12, 1), tablet: box(0, y, 12, 1), desktop: box(0, y, 12, 1) },
      ...rest,
    });
    const css = gridCss([
      at("period", 0, { frame: "bare" }),
      at("city", 1, { frame: "bare" }),
      at("tabs", 2, { frame: "plain", beside: ["period", "city"] }),
      at("inside", 2, { parent: { widget: "tabs", area: "a" } }),
      at("after", 3),
    ]);
    expect(css).not.toMatch(/data-mx-cell="(period|city)"/);
    expect(css.match(/"tabs"\]\{grid-column:1\/span 12;grid-row:1\//g)).toHaveLength(3);
    expect(css.match(/"after"\]\{grid-column:1\/span 12;grid-row:2\//g)).toHaveLength(3);
    // Inside an area the rows are its own.
    expect(css.match(/"inside"\]\{grid-column:1\/span 12;grid-row:3\//g)).toHaveLength(3);
  });

  it("follows the positions inside an area, for the eye and for the keyboard", () => {
    const at = (id: string, x: number, y: number) => ({
      id,
      parent: { widget: "bar", area: "filters" },
      layout: { phone: box(x, y, 3, 1), tablet: box(x, y, 3, 1), desktop: box(x, y, 3, 1) },
    });
    const moved = [at("first", 6, 0), at("second", 0, 1), at("third", 0, 0)];
    const css = gridCss(moved);
    for (const [id, order] of [
      ["third", 0],
      ["first", 6],
      ["second", 12],
    ]) {
      expect(css).toContain(`[data-mx-cell="${id}"]{order:${order}}`);
    }
    expect(gridCss(widgets)).not.toContain("order:");
    expect(inReadingOrder(moved).map((one) => one.id)).toEqual(["third", "first", "second"]);
  });

  it("no escribe un id o una caja que podrían salirse de la regla", () => {
    const css = gridCss([
      { id: 'x"]{}body{', layout: widgets[0]?.layout as never },
      { id: "b", layout: { ...widgets[0]?.layout, phone: box(Number.NaN, 0, 1, 1) } as never },
    ]);
    expect(css).not.toContain("body");
    expect(css).not.toContain('data-mx-cell="b"');
  });
});

describe("la carga del código de cada tipo", () => {
  const component = () => null;

  it("pide un tipo una vez, y solo el que se le pide", async () => {
    const asked: string[] = [];
    const loader = createComponentLoader({
      uno: async () => {
        asked.push("uno");
        return component;
      },
      dos: async () => {
        asked.push("dos");
        return component;
      },
    });
    const [first, second] = await Promise.all([loader.load("uno"), loader.load("uno")]);
    expect(first).toBe(second);
    expect(asked).toEqual(["uno"]);
  });

  it("una carga que falla no se recuerda: la siguiente vuelve a pedir", async () => {
    let calls = 0;
    const loader = createComponentLoader({
      uno: async () => {
        calls += 1;
        if (calls === 1) throw new Error("red caída");
        return component;
      },
    });
    await expect(loader.load("uno")).rejects.toThrow("red caída");
    await expect(loader.load("uno")).resolves.toBe(component);
  });

  it("una carga que no termina la corta el plazo", async () => {
    vi.useFakeTimers();
    try {
      const loader = createComponentLoader({ uno: () => new Promise(() => {}) });
      let failure: unknown;
      loader.load("uno").catch((error: unknown) => {
        failure = error;
      });
      await vi.advanceTimersByTimeAsync(COMPONENT_LOAD_MS - 1);
      expect(failure).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(String(failure)).toContain("timed out");
    } finally {
      vi.useRealTimers();
    }
  });

  it("un tipo sin carga, o que no entrega un componente, falla", async () => {
    const loader = createComponentLoader({ uno: async () => "texto" });
    await expect(loader.load("uno")).rejects.toThrow("not a component");
    await expect(loader.load("constructor")).rejects.toThrow("no loader");
  });
});

describe("visibleWhen con lo que se sabe hoy", () => {
  const w = (id: string, visibleWhen?: object[], parent?: string) =>
    ({
      id,
      layout: parent ? { parent: { widget: parent, area: "a" } } : {},
      ...(visibleWhen ? { visibleWhen } : {}),
    }) as unknown as Page["widgets"][number];

  const values = defaultValues({
    modo: { type: "choice", default: "detalle" },
    texto: { type: "text", default: "" },
    lista: { type: "list", itemType: "text", default: ["a", "b"] },
  });

  it("un grupo nunca se cumple: todavía no hay grupos que preguntar", () => {
    const visible = visibleWidgets(
      [w("g", [{ kind: "group", groups: ["0195f3a0-7c1e-7a10-8b2c-4d5e6f708192"] }]), w("h")],
      values,
    );
    expect([...visible]).toEqual(["h"]);
  });

  it("las variables se miran contra su valor por defecto", () => {
    const visible = visibleWidgets(
      [
        w("si", [{ kind: "variable_in", name: "modo", values: ["detalle"] }]),
        w("no", [{ kind: "variable_not_in", name: "modo", values: ["detalle"] }]),
        w("vacio", [{ kind: "variable_empty", name: "texto" }]),
        w("puesto", [{ kind: "variable_set", name: "texto" }]),
        w("lista", [{ kind: "variable_in", name: "lista", values: ["b"] }]),
      ],
      values,
    );
    expect([...visible].sort()).toEqual(["lista", "si", "vacio"]);
  });

  it("lo que está dentro de un contenedor oculto no se ve", () => {
    const visible = visibleWidgets(
      [
        w("caja", [{ kind: "variable_set", name: "texto" }]),
        w("hijo", undefined, "caja"),
        w("nieto", undefined, "hijo"),
        w("fuera"),
      ],
      values,
    );
    expect([...visible]).toEqual(["fuera"]);
  });
});

describe("el resultado que recibe un widget", () => {
  it("es el que entrega el motor de forma: sus tipos calzan", () => {
    const shaped: ShapedResult = {
      columns: [{ name: "tienda", type: "text", role: "dimension" }],
      rows: [["Norte"]],
      slots: { values: ["tienda"] },
      restRow: null,
      rowsBeforeLimit: 1,
      truncated: false,
    };
    // If the engine changes its shape, this assignment stops compiling (`pnpm typecheck`).
    const received: WidgetResult = shaped;
    expect(Object.keys(received).sort()).toEqual(
      ["columns", "restRow", "rows", "rowsBeforeLimit", "slots", "truncated"].sort(),
    );
  });
});

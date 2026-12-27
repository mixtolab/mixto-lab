import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createWidgetRegistry,
  type PreparedPage,
  preparePageWidgets,
  type WidgetDefinition,
  type WidgetRegistry,
  type WidgetUpgrade,
} from "./index";
import { bar, MOCK_WIDGETS, mockRegistry, tabs } from "./testing";

type Json = Record<string, unknown>;
const fixture = (name: string): Json & { widgets: Json[] } =>
  JSON.parse(
    readFileSync(new URL(`../../core/fixtures/page/${name}.json`, import.meta.url), "utf8"),
  );

/** El ejemplo de cinco widgets, con un cambio en su copia. */
function page(edit: (p: Json & { widgets: Json[] }) => void = () => {}) {
  const copy = structuredClone(fixture("v1-five-widgets"));
  edit(copy);
  return copy;
}
const at = (p: { widgets: Json[] }, i: number): Json => {
  const found = p.widgets[i];
  if (!found) throw new Error(`no widget ${i}`);
  return found;
};

function statuses(result: PreparedPage): Record<string, string> {
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return Object.fromEntries(
    result.widgets.map((w) => [w.widget.id, w.status === "ready" ? "ready" : w.reason]),
  );
}

/** El registro de mentira con un tipo cambiado. */
function registryWith(replaced: WidgetDefinition): WidgetRegistry {
  const registry = createWidgetRegistry();
  for (const d of MOCK_WIDGETS) {
    registry.register(d.manifest.type === replaced.manifest.type ? replaced : d, "catalog");
  }
  return registry;
}

const ALL_READY = { w1: "ready", w2: "ready", w3: "ready", w4: "ready", w5: "ready" };

describe("preparar una página para dibujarla", () => {
  it("una página buena sale con todos listos, con sus opciones resueltas", () => {
    const result = preparePageWidgets(page(), mockRegistry());
    expect(statuses(result)).toEqual(ALL_READY);
    if (!result.ok) return;
    const first = result.widgets[0];
    expect(first?.status === "ready" && first.options).toEqual({
      format: "currency",
      goal: null,
    });
  });

  it("un tipo que no está instalado deja sin dibujar solo ese widget", () => {
    const result = preparePageWidgets(
      page((p) => {
        at(p, 1).type = "no-instalado";
      }),
      mockRegistry(),
    );
    expect(statuses(result)).toEqual({ ...ALL_READY, w2: "unknown_widget_type" });
  });

  it("opciones que no pasan dejan sin dibujar solo ese widget", () => {
    const result = preparePageWidgets(
      page((p) => {
        at(p, 0).options = { format: "otro" };
      }),
      mockRegistry(),
    );
    expect(statuses(result)).toEqual({ ...ALL_READY, w1: "invalid_widget" });
  });

  it("un widget en versión vieja sale convertido, y su página guardada no cambia", () => {
    const raw = page();
    const before = JSON.stringify(raw);
    const result = preparePageWidgets(raw, mockRegistry());
    if (!result.ok) throw new Error("no");
    const bars = result.widgets.find((w) => w.widget.type === "bar");
    expect(bars?.widget.typeVersion).toBe(bar.manifest.version);
    expect(JSON.stringify(raw)).toBe(before);
  });

  it("una conversión que lanza aísla ese widget, y los demás salen", () => {
    const broken: WidgetUpgrade = () => {
      throw new Error("conversión rota");
    };
    const result = preparePageWidgets(page(), registryWith({ ...bar, upgrades: { 1: broken } }));
    const found = statuses(result);
    const bars = Object.entries(found).filter(([, s]) => s !== "ready");
    expect(bars.length).toBeGreaterThan(0);
    for (const [, reason] of bars) expect(reason).toBe("type_upgrade_failed");
    expect(Object.keys(found).length).toBe(5);
    if (result.ok) expect(result.errors.map((e) => e.widget)).toEqual(bars.map(([id]) => id));
  });

  it("una conversión que deja la página inválida aísla ese widget", () => {
    // Convierte con una ranura que no existe: la página convertida no pasa el contrato.
    const bad: WidgetUpgrade = (previous) => ({
      ...previous,
      options: { orientation: "diagonal" },
    });
    const result = preparePageWidgets(page(), registryWith({ ...bar, upgrades: { 1: bad } }));
    const found = statuses(result);
    expect(Object.values(found).filter((s) => s === "type_upgrade_failed").length).toBeGreaterThan(
      0,
    );
    expect(Object.values(found).filter((s) => s === "ready").length).toBeGreaterThan(2);
  });

  it("lo que lanza la revisión de un widget no cae sobre los demás", () => {
    const real = mockRegistry();
    const registry: WidgetRegistry = {
      ...real,
      parseOptions(type, version, options) {
        if (type === "table") throw new TypeError("falla del tipo");
        return real.parseOptions(type, version, options);
      },
    };
    const result = preparePageWidgets(page(), registry);
    if (!result.ok) throw new Error("no");
    const tables = result.widgets.filter((w) => w.widget.type === "table");
    expect(tables.length).toBeGreaterThan(0);
    for (const w of tables) expect(w.status === "unavailable" && w.reason).toBe("check_failed");
    expect(result.widgets.filter((w) => w.status === "ready").length).toBe(5 - tables.length);
  });

  it("un contenedor entrega sus áreas", () => {
    const raw = fixture("v1-all-parts");
    const result = preparePageWidgets(raw, mockRegistry());
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    const container = result.widgets.find((w) => w.widget.type === tabs.manifest.type);
    expect(container?.status === "ready" && (container.areas?.length ?? 0) > 0).toBe(true);
  });

  it("un documento que no valida no se dibuja", () => {
    const result = preparePageWidgets({ schemaVersion: 1 }, mockRegistry());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems.length).toBeGreaterThan(0);
  });
});

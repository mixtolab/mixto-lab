import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createWidgetRegistry,
  type PreparedPage,
  preparePageWidgets,
  type WidgetDefinition,
  type WidgetRegistry,
  type WidgetUpgrade,
  type WidgetVersion,
} from "./index";
import { bar, MOCK_WIDGETS, mockRegistry, tabs } from "./testing";

type Json = Record<string, unknown>;
const fixture = (name: string): Json & { widgets: Json[] } =>
  JSON.parse(
    readFileSync(new URL(`../../core/fixtures/page/${name}.json`, import.meta.url), "utf8"),
  );

/** The five-widget example, with a change in its copy. */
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

/** The fake registry with a changed type. */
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
    // Converts with a slot that does not exist: the converted page does not pass the contract.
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

  it("a title asks for the wholes its type says, and for all of them if it could not tell", () => {
    const needed = (says: NonNullable<WidgetVersion["says"]> | undefined) => {
      const [version = 0] = Object.keys(bar.versions).map(Number).sort().slice(-1);
      const current = bar.versions[version];
      if (!current?.data) throw new Error("bar has data");
      const wholes = { all: {}, each: {} };
      const own = { ...current, data: { ...current.data, wholes }, ...(says ? { says } : {}) };
      const registry = registryWith({ ...bar, versions: { ...bar.versions, [version]: own } });
      const result = preparePageWidgets(page(), registry);
      if (!result.ok) throw new Error("no");
      const found = result.widgets.find((one) => one.widget.type === "bar");
      return found?.status === "ready" ? found.wholes : null;
    };
    expect(needed(() => ["all", "none"])).toEqual({ all: { cuts: {}, said: true } });
    expect(needed(() => [])).toBeUndefined();
    const failing = () => {
      throw new TypeError("it could not tell");
    };
    expect(Object.keys(needed(failing) ?? {})).toEqual(["all", "each"]);
    // The parts of something: always the same ones.
    expect(needed(undefined)).toEqual({ all: { cuts: {} }, each: { cuts: {} } });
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

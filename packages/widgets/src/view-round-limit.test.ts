/**
 * La rama de tope agotado de `preparePageWidgets` (ADR 0166). Con datos no se alcanza: cada vuelta
 * que no cierra tiene al menos un problema y `culprits` le da a cada problema al menos un widget
 * convertido, que sale de las conversiones. La única forma de llegar es que `culprits` deje de
 * cumplirlo, y eso es lo que aquí se arma a mano.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  createWidgetRegistry,
  preparePageWidgets,
  type WidgetDefinition,
  type WidgetUpgrade,
} from "./index";
import { bar, MOCK_WIDGETS } from "./testing";

vi.mock("./page", async (original) => ({
  ...(await original<typeof import("./page")>()),
  culprits: () => [],
}));

const raw: unknown = JSON.parse(
  readFileSync(new URL("../../core/fixtures/page/v1-five-widgets.json", import.meta.url), "utf8"),
);

describe("si las vueltas de conversión se agotaran", () => {
  it("lo que quedó sin convertir no se dibuja con la versión equivocada", () => {
    // Una conversión de las barras que deja la página inválida.
    const bad: WidgetUpgrade = (previous) => ({
      ...previous,
      ...(previous.data ? { data: { ...previous.data, dataset: "no-existe" } } : {}),
    });
    const broken: WidgetDefinition = { ...bar, upgrades: { 1: bad } };
    const registry = createWidgetRegistry();
    for (const definition of MOCK_WIDGETS) {
      registry.register(definition.manifest.type === "bar" ? broken : definition, "catalog");
    }
    const result = preparePageWidgets(raw, registry);
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    const converted = result.widgets.filter((w) => w.widget.type === "bar");
    expect(converted.length).toBeGreaterThan(0);
    expect(converted.map((w) => w.status === "unavailable" && w.reason)).toEqual(
      converted.map(() => "type_upgrade_failed"),
    );
    expect(result.widgets.filter((w) => w.widget.type !== "bar").map((w) => w.status)).toEqual(
      result.widgets.filter((w) => w.widget.type !== "bar").map(() => "ready"),
    );
  });
});

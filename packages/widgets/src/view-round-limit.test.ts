/**
 * The exhausted-cap branch of `preparePageWidgets` (ADR 0166). With data it is not reached: each
 * round that does not close has at least one problem and `culprits` gives each problem at least one
 * converted widget, which comes from the conversions. The only way to arrive is for `culprits` to
 * stop meeting that, and that is what is built by hand here.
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
    // A conversion of the bars that leaves the page invalid.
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

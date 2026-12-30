/**
 * What is pending between a navigation and the page that draws it (review of ADR 0195). Without
 * this, a second event before the first one's page arrived was built over the old values and the
 * first change was lost.
 */
import type { PageVariableValue } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { resolveEvent } from "./interactions";
import type { ViewInteraction, ViewVariable } from "./model";
import { createPendingValues } from "./pending-values";
import { changeSearch } from "./variables-url";

const variable = (
  name: string,
  value: PageVariableValue,
  def: PageVariableValue,
): ViewVariable => ({
  name,
  label: name,
  value,
  default: def,
  remember: false,
  type: "choice",
  itemType: null,
  choices: [],
});

// What is seen: all regions and the sales.
const shown = [variable("region", null, null), variable("metrica", "venta", "venta")];
const regionChange: ViewInteraction[] = [
  { on: "change", action: "set_variable", variable: "region", from: null },
];
const metricChange: ViewInteraction[] = [
  { on: "change", action: "set_variable", variable: "metrica", from: null },
];

/** What the viewer does with an event: it resolves it over the latest and navigates with that. */
function emit(
  pending: ReturnType<typeof createPendingValues>,
  interactions: ViewInteraction[],
  value: PageVariableValue,
): string {
  const now = pending.over(shown);
  const { changes } = resolveEvent({
    interactions,
    event: "change",
    detail: { value },
    result: null,
    variables: now,
  });
  const target = changeSearch(now, changes, "");
  if (!target.ok) throw new Error("no cabe");
  const values = new Map(now.map((v) => [v.name, v.value]));
  for (const [name, v] of changes) values.set(name, v);
  pending.navigated(target.search, values);
  return target.search;
}

describe("lo pendiente entre una navegación y su página", () => {
  it("un segundo cambio antes de que llegue la página del primero conserva el primero", () => {
    const pending = createPendingValues();
    emit(pending, regionChange, "Sur");
    const second = new URLSearchParams(emit(pending, metricChange, "tickets"));
    expect(second.get("v.region")).toBe("Sur");
    expect(second.get("v.metrica")).toBe("tickets");
  });

  it("sin lo pendiente, el segundo cambio pierde el primero (el caso que se arregla)", () => {
    const { changes } = resolveEvent({
      interactions: metricChange,
      event: "change",
      detail: { value: "tickets" },
      result: null,
      variables: shown,
    });
    const target = changeSearch(shown, changes, "");
    expect(target.ok && new URLSearchParams(target.search).get("v.region")).toBeNull();
  });

  it("la página de una navegación anterior no lo suelta; la de la última sí", () => {
    const pending = createPendingValues();
    const first = emit(pending, regionChange, "Sur");
    const second = emit(pending, metricChange, "tickets");
    pending.rendered(first);
    expect(pending.over(shown).map((v) => v.value)).toEqual(["Sur", "tickets"]);
    // The same query with another encoding is the same address.
    pending.rendered(second.replace("v.region", "v%2Eregion"));
    expect(pending.over(shown)).toBe(shown);
  });

  it("atrás o adelante lo sueltan: manda la entrada del historial", () => {
    const pending = createPendingValues();
    emit(pending, regionChange, "Sur");
    pending.forget();
    expect(pending.over(shown)).toBe(shown);
  });

  it("un valor pendiente que es «nada elegido» también cuenta", () => {
    const pending = createPendingValues();
    pending.navigated("?vn=metrica", new Map([["metrica", null]]));
    expect(pending.over(shown).find((v) => v.name === "metrica")?.value).toBeNull();
  });
});

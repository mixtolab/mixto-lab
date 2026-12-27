import { describe, expect, it } from "vitest";
import type { ComparisonRule } from "./comparison-rule";
import {
  comparisonRuleDocument,
  pageComparisonRuleNames,
  pageDatasetsInUse,
} from "./comparison-rule";
import { documentErrorReason } from "./documents";
import { validatePage } from "./page-document";

const SALES = "0190aaaa-0000-7000-8000-0000000000a1";
const CALENDAR = "0190aaaa-0000-7000-8000-0000000000c1";
const OTHER_CALENDAR = "0190aaaa-0000-7000-8000-0000000000c2";

const calendar = (datasetId: string): ComparisonRule => ({
  alignment: { kind: "calendar", datasetId, dateColumn: "dia", compareColumn: "contra" },
});

const box = (y: number) => ({ x: 0, y, w: 3, h: 2 });
const widget = (id: string, y: number, data: object) => ({
  id,
  type: "table",
  typeVersion: 1,
  title: id,
  layout: { phone: box(y), tablet: box(y), desktop: box(y) },
  data: { dataset: "ventas", params: {}, slots: {}, ...data },
  options: {},
});

function page() {
  const checked = validatePage({
    schemaVersion: 1,
    title: "Comparaciones",
    datasets: { ventas: { id: SALES } },
    variables: {
      alternador: { type: "comparison", default: { kind: "rule", name: "por_defecto" } },
    },
    widgets: [
      widget("w1", 0, { compare: { against: { kind: "rule", name: "comercial" } } }),
      widget("w2", 2, {
        extra: {
          total: { shape: {}, slots: {}, compare: { against: { kind: "rule", name: "feriados" } } },
        },
      }),
      widget("w3", 4, { compare: { against: { kind: "rule", name: "comercial" } } }),
      widget("w4", 6, { compare: { against: { kind: "variable", name: "alternador" } } }),
    ],
  });
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  return checked.page;
}

describe("reglas que una página nombra", () => {
  it("salen de la comparación principal, de las adicionales y del valor por defecto", () => {
    expect(pageComparisonRuleNames(page())).toEqual(["comercial", "feriados", "por_defecto"]);
  });

  it("el calendario de una regla cuenta como dataset en uso; el desplazamiento no", () => {
    const rules = new Map<string, ComparisonRule>([
      ["comercial", calendar(CALENDAR)],
      ["feriados", { alignment: { kind: "shift", amount: 52, unit: "week" } }],
      ["por_defecto", calendar(OTHER_CALENDAR)],
      ["que_nadie_nombra", calendar("0190aaaa-0000-7000-8000-0000000000c9")],
    ]);
    expect(pageDatasetsInUse(page(), rules)).toEqual([SALES, CALENDAR, OTHER_CALENDAR]);
  });
});

describe("el documento de una regla", () => {
  it("guarda y vuelve a leer las dos alineaciones", () => {
    for (const rule of [
      calendar(CALENDAR),
      { alignment: { kind: "shift", amount: 3, unit: "month" } } satisfies ComparisonRule,
    ]) {
      const stored = comparisonRuleDocument.serialize(rule);
      expect(comparisonRuleDocument.parse(stored)).toEqual({ value: rule, upgradedFrom: null });
    }
  });

  it.each<[string, unknown]>([
    ["desplazar cero", { kind: "shift", amount: 0, unit: "day" }],
    ["una unidad que no existe", { kind: "shift", amount: 1, unit: "fortnight" }],
    ["un calendario sin dataset", { kind: "calendar", dateColumn: "a", compareColumn: "b" }],
    ["una alineación que no existe", { kind: "nearest" }],
  ])("rechaza %s", (_name, alignment) => {
    let reason: unknown = "no error";
    try {
      comparisonRuleDocument.parse({ schemaVersion: 1, alignment });
    } catch (error) {
      reason = documentErrorReason(error);
    }
    expect(reason).toBe("schema_mismatch");
  });
});

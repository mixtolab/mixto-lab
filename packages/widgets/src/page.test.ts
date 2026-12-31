import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createWidgetRegistry,
  type DataDeclaration,
  optionFieldRef,
  optionVariableRef,
  preparePageWidgets,
  resolveWidgetOptions,
  validatePageWidgets,
  WIDGET_PAGE_PROBLEM_REASONS,
  WIDGET_RULE_REASONS,
  type WidgetDefinition,
  type WidgetRegistry,
  type WidgetUpgrade,
  type WidgetVersion,
} from "./index";
import { bar, kpiCard, labelled, MOCK_WIDGETS, mockRegistry, table, tabs, text } from "./testing";

type Json = Record<string, unknown>;
const fixture = (name: string): Json =>
  JSON.parse(
    readFileSync(new URL(`../../core/fixtures/page/${name}.json`, import.meta.url), "utf8"),
  );

/** The example with a change in its copy. */
function edited(name: string, edit: (page: Json & { widgets: Json[] }) => void): unknown {
  const page = structuredClone(fixture(name)) as Json & { widgets: Json[] };
  edit(page);
  return page;
}
const w = (page: { widgets: Json[] }, i: number): Json => {
  const found = page.widgets[i];
  if (!found) throw new Error(`no widget ${i}`);
  return found;
};
const dataOf = (widget: Json): Json => widget.data as Json;
const slotsOf = (widget: Json): Json => dataOf(widget).slots as Json;

function problemsOf(raw: unknown, registry: WidgetRegistry = mockRegistry()) {
  const result = validatePageWidgets(raw, registry);
  return result.ok ? [] : result.problems;
}

const registryWith = (...definitions: WidgetDefinition[]) => {
  const registry = createWidgetRegistry();
  for (const d of definitions) registry.register(d, "catalog");
  return registry;
};
const replaced = (...definitions: WidgetDefinition[]) =>
  registryWith(
    ...MOCK_WIDGETS.filter((d) => !definitions.some((x) => x.manifest.type === d.manifest.type)),
    ...definitions,
  );

/** Version 1 of a type with changes. */
function withV1(definition: WidgetDefinition, patch: Partial<WidgetVersion>): WidgetDefinition {
  const v1 = definition.versions[1];
  if (!v1) throw new Error(`${definition.manifest.type} has version 1`);
  return { ...definition, versions: { ...definition.versions, 1: { ...v1, ...patch } } };
}
const dataV1 = (definition: WidgetDefinition): DataDeclaration => {
  const data = definition.versions[1]?.data;
  if (!data) throw new Error(`${definition.manifest.type} has data`);
  return data;
};

/** A type with a version 2 equal to 1 and whatever conversion is given. */
function twoVersions(definition: WidgetDefinition, upgrade: WidgetUpgrade): WidgetDefinition {
  const v1 = definition.versions[1];
  if (!v1) throw new Error(`${definition.manifest.type} has version 1`);
  return {
    ...definition,
    manifest: { ...definition.manifest, version: 2 },
    versions: { 1: v1, 2: v1 },
    upgrades: { 1: upgrade },
  };
}

describe("la página contra los tipos de widget", () => {
  it("el ejemplo de cinco widgets valida contra los de mentira, y su barra sube a la versión 2", () => {
    const result = validatePageWidgets(fixture("v1-five-widgets"), mockRegistry());
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    expect(result.upgradedWidgets).toEqual([{ id: "w5", type: "bar", from: 1, to: 2 }]);
    expect(result.page.widgets.map((x) => [x.type, x.typeVersion])).toEqual([
      ["kpi-card", 1],
      ["table", 1],
      ["table", 1],
      ["line", 1],
      ["bar", 2],
    ]);
    expect(result.page.widgets[4]?.options).toEqual({ orientation: "horizontal" });
  });

  it("el ejemplo con todas las partes valida: extra, eventos con punto, áreas y bar 2", () => {
    const result = validatePageWidgets(fixture("v1-all-parts"), mockRegistry());
    expect(result.ok ? result.upgradedWidgets : result.problems).toEqual([]);
  });

  const CASES: readonly {
    rule: string;
    name: string;
    raw: () => unknown;
    registry?: () => WidgetRegistry;
    problems: readonly { path: string; reason: string; params: object }[];
  }[] = [
    {
      rule: "unknown_widget_type",
      name: "un tipo que no está en el registro",
      raw: () =>
        edited("v1-five-widgets", (p) => {
          w(p, 0).type = "kpi-cards";
        }),
      problems: [
        { path: "/widgets/0/type", reason: "unknown_widget_type", params: { type: "kpi-cards" } },
      ],
    },
    {
      rule: "newer_type_version",
      name: "una versión del tipo que no está registrada",
      raw: () =>
        edited("v1-five-widgets", (p) => {
          w(p, 0).typeVersion = 2;
        }),
      problems: [
        {
          path: "/widgets/0/typeVersion",
          reason: "newer_type_version",
          params: { typeVersion: 2, currentVersion: 1 },
        },
      ],
    },
    {
      rule: "options",
      name: "una opción fuera de la lista",
      raw: () =>
        edited("v1-five-widgets", (p) => {
          w(p, 0).options = { format: "euros" };
        }),
      problems: [
        {
          path: "/widgets/0/options/format",
          reason: "not_allowed",
          params: { allowed: ["number", "currency", "percent"] },
        },
      ],
    },
    {
      rule: "options",
      name: "una opción que el tipo no conoce",
      raw: () =>
        edited("v1-five-widgets", (p) => {
          w(p, 0).options = { color: "rojo" };
        }),
      problems: [{ path: "/widgets/0/options/color", reason: "unknown_key", params: {} }],
    },
    {
      rule: "options",
      name: "una opción obligatoria que falta",
      raw: () =>
        edited("v1-all-parts", (p) => {
          w(p, 2).options = {};
        }),
      problems: [{ path: "/widgets/2/options/tabs", reason: "required", params: {} }],
    },
    {
      rule: "data_not_allowed",
      name: "datos en un tipo que no lleva",
      raw: () =>
        edited("v1-all-parts", (p) => {
          w(p, 2).data = w(p, 1).data;
        }),
      problems: [{ path: "/widgets/2/data", reason: "data_not_allowed", params: {} }],
    },
    {
      rule: "required",
      name: "un tipo que pide datos, sin ellos",
      raw: () =>
        edited("v1-five-widgets", (p) => {
          delete w(p, 0).data;
        }),
      problems: [{ path: "/widgets/0/data", reason: "required", params: {} }],
    },
    {
      rule: "unknown_slot",
      name: "una ranura que el tipo no tiene",
      raw: () =>
        edited("v1-five-widgets", (p) => {
          slotsOf(w(p, 0)).total = ["venta_neta"];
        }),
      problems: [
        {
          path: "/widgets/0/data/slots/total",
          reason: "unknown_slot",
          params: { allowed: ["value"] },
        },
      ],
    },
    {
      rule: "required",
      name: "una ranura obligatoria que falta",
      raw: () =>
        edited("v1-five-widgets", (p) => {
          delete slotsOf(w(p, 1)).rows;
        }),
      problems: [{ path: "/widgets/1/data/slots/rows", reason: "required", params: {} }],
    },
    {
      rule: "too_many",
      name: "más campos que el máximo de la ranura",
      raw: () =>
        edited("v1-five-widgets", (p) => {
          slotsOf(w(p, 0)).value = ["venta_neta", "venta_neta"];
        }),
      problems: [
        { path: "/widgets/0/data/slots/value", reason: "too_many", params: { maximum: 1 } },
      ],
    },
    {
      rule: "wrong_role",
      name: "una medida en una ranura de dimensión",
      raw: () =>
        edited("v1-five-widgets", (p) => {
          slotsOf(w(p, 1)).rows = ["venta_neta"];
        }),
      problems: [
        {
          path: "/widgets/1/data/slots/rows/0",
          reason: "wrong_role",
          params: { expected: ["dimension"], actual: "measure" },
        },
      ],
    },
    {
      rule: "wrong_role",
      name: "una variable de campo cuyos candidatos son medidas, en una ranura de dimensión",
      raw: () =>
        edited("v1-all-parts", (p) => {
          slotsOf(w(p, 3)).axis = [{ kind: "variable", name: "metrica" }];
        }),
      problems: [
        {
          path: "/widgets/3/data/slots/axis/0",
          reason: "wrong_role",
          params: {
            expected: ["dimension"],
            actual: "measure",
            name: "venta",
            variable: "metrica",
          },
        },
      ],
    },
    {
      rule: "unknown_extra",
      name: "una forma adicional que el tipo no acepta",
      raw: () =>
        edited("v1-all-parts", (p) => {
          const extra = dataOf(w(p, 3)).extra as Json;
          extra.trend = extra.totals;
          delete extra.totals;
        }),
      problems: [
        {
          path: "/widgets/3/data/extra/trend",
          reason: "unknown_extra",
          params: { allowed: ["totals"] },
        },
      ],
    },
    {
      rule: "compare_not_allowed",
      name: "comparación en un tipo que no la admite",
      raw: () =>
        edited("v1-all-parts", (p) => {
          dataOf(w(p, 6)).compare = { against: { kind: "previous_year" }, rangeParam: "rango" };
        }),
      problems: [{ path: "/widgets/6/data/compare", reason: "compare_not_allowed", params: {} }],
    },
    {
      rule: "compare_not_allowed",
      name: "comparación en una forma adicional que no la admite",
      raw: () =>
        edited("v1-all-parts", (p) => {
          const totals = (dataOf(w(p, 3)).extra as Json).totals as Json;
          totals.compare = { against: { kind: "previous_year" }, rangeParam: "rango" };
        }),
      problems: [
        { path: "/widgets/3/data/extra/totals/compare", reason: "compare_not_allowed", params: {} },
      ],
    },
    {
      rule: "unknown_event",
      name: "un evento que el tipo no emite",
      raw: () =>
        edited("v1-all-parts", (p) => {
          ((w(p, 3).interactions as Json[])[0] as Json).on = "hover";
        }),
      problems: [
        {
          path: "/widgets/3/interactions/0/on",
          reason: "unknown_event",
          params: { allowed: ["open", "select"] },
        },
      ],
    },
    {
      rule: "unknown_event",
      name: "un evento de la versión 2 en un widget de la versión 1",
      raw: () =>
        edited("v1-all-parts", (p) => {
          w(p, 3).typeVersion = 1;
        }),
      problems: [
        { path: "/widgets/3/options/stacked", reason: "unknown_key", params: {} },
        { path: "/widgets/3/options/annotations", reason: "unknown_key", params: {} },
        {
          path: "/widgets/3/interactions/1/on",
          reason: "unknown_event",
          params: { allowed: ["select"] },
        },
      ],
    },
    {
      rule: "event_without_point",
      name: "el punto elegido en un evento que no lo trae (set_variable)",
      raw: () =>
        edited("v1-all-parts", (p) => {
          ((w(p, 1).interactions as Json[])[0] as Json).from = { kind: "point", field: "codigo" };
        }),
      problems: [
        {
          path: "/widgets/1/interactions/0/from",
          reason: "event_without_point",
          params: { event: "change" },
        },
      ],
    },
    {
      rule: "event_without_point",
      name: "el punto elegido en un evento que no lo trae (open_page)",
      raw: () =>
        edited("v1-all-parts", (p) => {
          (w(p, 1).interactions as Json[])[1] = {
            on: "reset",
            action: "open_page",
            page: "0195f3a0-7c1e-7a12-a4e5-f60718293a4b",
            pass: { region: { kind: "point", field: "codigo" } },
          };
        }),
      problems: [
        {
          path: "/widgets/1/interactions/1/pass/region",
          reason: "event_without_point",
          params: { event: "reset" },
        },
      ],
    },
    {
      rule: "event_without_value",
      name: "escribir una variable con un evento que no trae valor",
      raw: () =>
        edited("v1-all-parts", (p) => {
          (w(p, 1).interactions as Json[])[1] = {
            on: "reset",
            action: "set_variable",
            variable: "region",
          };
        }),
      problems: [
        {
          path: "/widgets/1/interactions/1",
          reason: "event_without_value",
          params: { event: "reset" },
        },
      ],
    },
    {
      rule: "wrong_variable_type",
      name: "un control que escribe una variable de otro tipo",
      raw: () =>
        edited("v1-all-parts", (p) => {
          ((w(p, 0).interactions as Json[])[0] as Json).variable = "region";
        }),
      problems: [
        {
          path: "/widgets/0/interactions/0/variable",
          reason: "wrong_variable_type",
          params: { expected: ["date_range"], actual: "choice" },
        },
      ],
    },
    {
      rule: "not_a_container",
      name: "un widget dentro de uno que no es contenedor",
      raw: () =>
        edited("v1-all-parts", (p) => {
          (w(p, 4).layout as Json).parent = { widget: "filtro_region", area: "resumen" };
        }),
      problems: [
        {
          path: "/widgets/4/layout/parent/widget",
          reason: "not_a_container",
          params: { type: "select" },
        },
      ],
    },
    {
      rule: "unknown_area",
      name: "un área que el contenedor no tiene",
      raw: () =>
        edited("v1-all-parts", (p) => {
          ((w(p, 4).layout as Json).parent as Json).area = "otra";
        }),
      problems: [
        {
          path: "/widgets/4/layout/parent/area",
          reason: "unknown_area",
          params: { allowed: ["detalle", "resumen"] },
        },
      ],
    },
    {
      rule: "duplicate_name",
      name: "un contenedor que repite un área",
      raw: () =>
        edited("v1-all-parts", (p) => {
          const options = w(p, 2).options as Json;
          options.tabs = [...(options.tabs as Json[]), { id: "resumen", label: "Otra vez" }];
        }),
      problems: [
        {
          path: "/widgets/2/options/tabs/2/id",
          reason: "duplicate_name",
          params: { name: "resumen" },
        },
      ],
    },
    {
      rule: "unknown_field",
      name: "una opción que nombra un campo que la forma no entrega",
      raw: () =>
        edited("v1-five-widgets", (p) => {
          w(p, 1).options = {
            columns: [{ field: { kind: "field", field: "margen" }, width: "wide" }],
          };
        }),
      problems: [
        {
          path: "/widgets/1/options/columns/0/field/field",
          reason: "unknown_field",
          params: { name: "margen" },
        },
      ],
    },
    {
      rule: "unknown_variable",
      name: "una opción que nombra una variable que no existe",
      raw: () =>
        edited("v1-five-widgets", (p) => {
          w(p, 0).options = { scope: { kind: "variable", name: "zona" } };
        }),
      registry: () => {
        const options = z.strictObject({ scope: optionVariableRef().nullable().default(null) });
        const v1 = kpiCard.versions[1];
        if (!v1) throw new Error("kpi-card has version 1");
        return replaced({
          ...kpiCard,
          versions: { 1: { ...v1, ...labelled(options) } },
        });
      },
      problems: [
        {
          path: "/widgets/0/options/scope/name",
          reason: "unknown_variable",
          params: { name: "zona" },
        },
      ],
    },
    {
      rule: "unknown_slot",
      name: "una ranura llamada constructor no encuentra lo heredado",
      raw: () =>
        edited("v1-five-widgets", (p) => {
          slotsOf(w(p, 1))["constructor"] = ["tienda"];
        }),
      problems: [
        {
          path: "/widgets/1/data/slots/constructor",
          reason: "unknown_slot",
          params: { allowed: ["rows", "values"] },
        },
      ],
    },
    {
      rule: "unknown_extra",
      name: "una forma adicional llamada constructor no encuentra lo heredado",
      raw: () =>
        edited("v1-all-parts", (p) => {
          const extra = dataOf(w(p, 3)).extra as Json;
          extra["constructor"] = extra.totals;
        }),
      problems: [
        {
          path: "/widgets/3/data/extra/constructor",
          reason: "unknown_extra",
          params: { allowed: ["totals"] },
        },
      ],
    },
    {
      rule: "unknown_event",
      name: "un evento llamado constructor no encuentra lo heredado",
      raw: () =>
        edited("v1-all-parts", (p) => {
          ((w(p, 1).interactions as Json[])[1] as Json).on = "constructor";
        }),
      problems: [
        {
          path: "/widgets/1/interactions/1/on",
          reason: "unknown_event",
          params: { allowed: ["change", "reset"] },
        },
      ],
    },
    // Rules that had no case (review observation).
    {
      rule: "too_few",
      name: "menos campos que el mínimo de la ranura",
      raw: () => fixture("v1-five-widgets"),
      registry: () => {
        const data = dataV1(kpiCard);
        const value = data.slots.value;
        if (!value) throw new Error("kpi-card has a value slot");
        return replaced(
          withV1(kpiCard, { data: { ...data, slots: { value: { ...value, min: 2, max: 3 } } } }),
        );
      },
      problems: [
        { path: "/widgets/0/data/slots/value", reason: "too_few", params: { minimum: 2 } },
      ],
    },
    {
      rule: "required",
      name: "una forma adicional obligatoria que falta",
      raw: () => fixture("v1-five-widgets"),
      registry: () => {
        const data = dataV1(kpiCard);
        const trend = data.extra.trend;
        if (!trend) throw new Error("kpi-card has a trend");
        return replaced(
          withV1(kpiCard, { data: { ...data, extra: { trend: { ...trend, required: true } } } }),
        );
      },
      problems: [{ path: "/widgets/0/data/extra/trend", reason: "required", params: {} }],
    },
    {
      rule: "unknown_slot",
      name: "una ranura que la forma adicional no tiene",
      raw: () =>
        edited("v1-all-parts", (p) => {
          const totals = (dataOf(w(p, 3)).extra as Json).totals as Json;
          (totals.slots as Json).axis = ["venta"];
        }),
      problems: [
        {
          path: "/widgets/3/data/extra/totals/slots/axis",
          reason: "unknown_slot",
          params: { allowed: ["values"] },
        },
      ],
    },
    {
      rule: "unknown_field",
      name: "una opción que nombra un campo en un widget sin datos",
      raw: () =>
        edited("v1-all-parts", (p) => {
          w(p, 5).options = { text: "Notas", field: { kind: "field", field: "venta" } };
        }),
      registry: () =>
        replaced(
          withV1(
            text,
            labelled(
              z.strictObject({
                text: z.string().min(1).max(20_000),
                field: optionFieldRef().nullable().default(null),
              }),
            ),
          ),
        ),
      problems: [
        {
          path: "/widgets/5/options/field/field",
          reason: "unknown_field",
          params: { name: "venta" },
        },
      ],
    },
    // Minor 3: the fault belongs to the conversion that breaks, not to all that go up.
    {
      rule: "type_upgrade_failed",
      name: "dos tipos que suben y una sola conversión rota",
      raw: () => fixture("v1-five-widgets"),
      registry: () =>
        replaced(
          twoVersions(kpiCard, (p) => p),
          { ...bar, upgrades: { 1: (p) => ({ ...p, options: { orientation: "diagonal" } }) } },
        ),
      problems: [
        {
          path: "/widgets/4/typeVersion",
          reason: "type_upgrade_failed",
          params: { type: "bar", typeVersion: 1 },
        },
      ],
    },
    {
      rule: "type_upgrade_failed",
      name: "un contenedor que al subir deja a un hijo sin su área, junto a otro que sube bien",
      raw: () =>
        edited("v1-all-parts", (p) => {
          w(p, 3).typeVersion = 1;
          w(p, 3).options = { orientation: "vertical" };
          delete w(p, 3).interactions;
        }),
      registry: () =>
        replaced(
          twoVersions(tabs, (p) => ({
            ...p,
            options: { ...p.options, tabs: [{ id: "general", label: "General" }] },
          })),
        ),
      problems: [
        {
          path: "/widgets/2/typeVersion",
          reason: "type_upgrade_failed",
          params: { type: "tabs", typeVersion: 1 },
        },
      ],
    },
    {
      rule: "type_upgrade_failed",
      name: "una conversión que lanza",
      raw: () => fixture("v1-five-widgets"),
      registry: () =>
        replaced({
          ...bar,
          upgrades: {
            1: () => {
              throw new Error("rota");
            },
          },
        }),
      problems: [
        {
          path: "/widgets/4/typeVersion",
          reason: "type_upgrade_failed",
          params: { type: "bar", typeVersion: 1 },
        },
      ],
    },
    {
      rule: "type_upgrade_failed",
      name: "una conversión que deja la página inválida",
      raw: () => fixture("v1-five-widgets"),
      registry: () =>
        replaced({
          ...bar,
          upgrades: { 1: (p) => ({ ...p, options: { orientation: "diagonal" } }) },
        }),
      problems: [
        {
          path: "/widgets/4/typeVersion",
          reason: "type_upgrade_failed",
          params: { type: "bar", typeVersion: 1 },
        },
      ],
    },
    ...WIDGET_RULE_REASONS.map((reason) => ({
      rule: reason,
      name: "lo que el tipo dice que no podría dibujar",
      raw: () => fixture("v1-five-widgets"),
      registry: () =>
        replaced(
          withV1(kpiCard, {
            check: () => [{ reason, path: ["options", "format"], params: {} }],
          }),
        ),
      problems: [{ path: "/widgets/0/options/format", reason, params: {} }],
    })),
  ];

  it.each(CASES.map((c) => [c.rule, c.name, c] as const))("%s: %s", (_rule, _name, c) => {
    expect(problemsOf(c.raw(), c.registry ? c.registry() : mockRegistry())).toEqual(c.problems);
  });

  it("tiene al menos un caso por cada razón propia", () => {
    const covered = new Set(CASES.map((c) => c.rule));
    expect(WIDGET_PAGE_PROBLEM_REASONS.filter((r) => !covered.has(r))).toEqual([]);
  });

  it("las reglas del tipo reciben las opciones ya validadas y las ranuras de su widget", () => {
    const check = vi.fn(() => []);
    expect(problemsOf(fixture("v1-five-widgets"), replaced(withV1(kpiCard, { check })))).toEqual(
      [],
    );
    const first = w(fixture("v1-five-widgets") as { widgets: Json[] }, 0);
    // Twice: the page as it arrived and, because its bar is upgraded, the converted one.
    const input = { options: { format: "currency", goal: null }, slots: slotsOf(first) };
    expect(check.mock.calls).toEqual([[input], [input]]);
  });

  it("con opciones que no pasan el esquema, las reglas del tipo no se corren", () => {
    const check = vi.fn(() => []);
    const raw = edited("v1-five-widgets", (p) => {
      w(p, 0).options = { format: "euros" };
    });
    expect(problemsOf(raw, replaced(withV1(kpiCard, { check })))).toHaveLength(1);
    expect(check).not.toHaveBeenCalled();
  });

  it("para dibujar no se corren: el componente dice en su celda qué falla", () => {
    const check = vi.fn(() => [{ reason: "mixed_stack" as const, path: ["options"], params: {} }]);
    const prepared = preparePageWidgets(
      fixture("v1-five-widgets"),
      replaced(withV1(kpiCard, { check })),
    );
    expect(prepared.ok && prepared.widgets[0]?.status).toBe("ready");
    expect(check).not.toHaveBeenCalled();
  });

  it("unas reglas que no son una función no entran al registro", () => {
    const check = "no" as unknown as NonNullable<WidgetVersion["check"]>;
    expect(() => replaced(withV1(kpiCard, { check }))).toThrow(/does not meet the contract/);
  });

  it("un tipo que no está no se acepta en silencio, aunque la página sea válida en lo demás", () => {
    const result = validatePageWidgets(fixture("v1-five-widgets"), registryWith(kpiCard, table));
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.problems.map((p) => [p.path, p.reason])).toEqual([
      ["/widgets/3/type", "unknown_widget_type"],
      ["/widgets/4/type", "unknown_widget_type"],
    ]);
  });

  it("los problemas del documento salen primero, sin mirar los tipos", () => {
    const raw = edited("v1-five-widgets", (p) => {
      w(p, 0).type = "kpi-cards";
      w(p, 0).title = 7;
    });
    expect(problemsOf(raw).map((p) => [p.path, p.reason])).toEqual([
      ["/widgets/0/title", "wrong_type"],
    ]);
  });

  it.each([
    [
      "una lista",
      z.strictObject({
        m: z
          .array(z.array(z.array(z.string())))
          .nullable()
          .default(null),
      }),
      (grid: number[][]) => [grid],
    ],
    [
      "un mapa",
      z.strictObject({
        m: z
          .record(z.string(), z.array(z.array(z.string())))
          .nullable()
          .default(null),
      }),
      (grid: number[][]) => ({ a: grid }),
    ],
  ] as const)(
    "un esquema de opciones sin topes no hace caer la validación (%s)",
    (_name, bounded, wrap) => {
      // The type author forgot the caps. The document sets them (lists of up to 500, 1 MiB), and
      // 500 × 500 numbers fit under a single element: 250,000 problems that Zod gathers with
      // `push(...lista)`, and that throws RangeError (ADR 0151, «Second review»).
      const v1 = kpiCard.versions[1];
      if (!v1) throw new Error("kpi-card has version 1");
      const registry = replaced({
        ...kpiCard,
        versions: { 1: { ...v1, ...labelled(bounded) } },
      });
      const grid = Array.from({ length: 500 }, () => Array<number>(500).fill(1));
      const raw = edited("v1-five-widgets", (p) => {
        w(p, 0).options = { m: wrap(grid) };
      });
      expect(problemsOf(raw, registry)).toEqual([
        { path: "/widgets/0/options", reason: "too_many_problems", params: { shown: 0 } },
      ]);
    },
  );

  it("muchos problemas en las opciones se cortan en el tope", () => {
    const options = z.strictObject({ m: z.array(z.string()).max(500).default([]) });
    const v1 = kpiCard.versions[1];
    if (!v1) throw new Error("kpi-card has version 1");
    const registry = replaced({
      ...kpiCard,
      versions: { 1: { ...v1, ...labelled(options) } },
    });
    const raw = edited("v1-five-widgets", (p) => {
      w(p, 0).options = { m: Array(500).fill(1) };
    });
    const problems = problemsOf(raw, registry);
    expect(problems).toHaveLength(101);
    expect(problems.at(-1)).toEqual({
      path: "",
      reason: "too_many_problems",
      params: { shown: 100 },
    });
  });

  it("validar no llama a la carga de ningún componente", () => {
    let loads = 0;
    const counted = MOCK_WIDGETS.map((d) => ({
      ...d,
      load: () => {
        loads += 1;
        return Promise.resolve("x");
      },
    }));
    const registry = registryWith(...counted);
    expect(validatePageWidgets(fixture("v1-all-parts"), registry).ok).toBe(true);
    expect(validatePageWidgets(fixture("v1-five-widgets"), registry).ok).toBe(true);
    expect(loads).toBe(0);
  });

  it("las opciones que recibe el componente traen los valores por defecto", () => {
    const registry = mockRegistry();
    const result = validatePageWidgets(fixture("v1-five-widgets"), registry);
    const first = result.ok ? result.page.widgets[0] : undefined;
    if (!first) throw new Error("the example is valid");
    expect(resolveWidgetOptions(registry, first)).toEqual({ format: "currency", goal: null });
    expect(resolveWidgetOptions(registry, { ...first, options: {} })).toEqual({
      format: "number",
      goal: null,
    });
  });
});

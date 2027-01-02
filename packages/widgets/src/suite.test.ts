import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PAGE_NAME_PATTERN, WIDGET_OPTION_PATTERNS } from "@mixto/core";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  checkWidgetContract,
  checkWidgetDefinition,
  copyOptionSchema,
  freezeOptionRules,
  freezeOptions,
  freezeVersion,
  optionFieldRef,
  optionNodeKind,
  optionVariableRef,
  WIDGET_DEFINITION_REASONS,
  WIDGET_OPTION_FORMATS,
  WIDGET_OPTION_NODES,
  WIDGET_SUITE_REASONS,
  type WidgetDefinition,
  type WidgetHarness,
  type WidgetVersion,
} from "./index";
import {
  bar,
  kpiCard,
  labelled,
  labelsFor,
  MOCK_EXAMPLES,
  MOCK_WIDGETS,
  mockHarness,
  tabs,
  valueLabelsFor,
} from "./testing";

/** Version `v` of a type with changes. */
function patchVersion(
  definition: WidgetDefinition,
  v: number,
  patch: Partial<WidgetVersion>,
): WidgetDefinition {
  const current = definition.versions[v];
  if (!current) throw new Error(`no version ${v}`);
  const next = { ...current, ...patch };
  if (patch.options && !patch.optionLabels) next.optionLabels = labelsFor(patch.options);
  if (patch.options && !patch.valueLabels) next.valueLabels = valueLabelsFor(patch.options);
  return { ...definition, versions: { ...definition.versions, [v]: next } };
}

const panelOf = (...options: string[]) => ({
  sections: [{ label: { es: "Números", en: "Numbers" }, options }],
});

const kpi1 = (): WidgetVersion => {
  const v = kpiCard.versions[1];
  if (!v) throw new Error("kpi-card has no version 1");
  return v;
};

const harnessFor = (definition: WidgetDefinition, patch: Partial<WidgetHarness> = {}) => ({
  ...mockHarness(definition),
  ...patch,
});

interface Case {
  readonly rule: string;
  readonly name: string;
  readonly definition: () => WidgetDefinition;
  readonly harness?: (definition: WidgetDefinition) => WidgetHarness;
  /** The complete list of problems. Each case breaks a single thing: there is just one. */
  readonly problems: readonly [{ path: string; reason: string; params?: object }];
}

/** An `options_not_plain` case: kpi-card with that option, and the problem in its path. */
const notPlain = (
  name: string,
  option: string,
  schema: z.ZodType,
  detail: string,
  at: string = option,
): Case => ({
  rule: "options_not_plain",
  name,
  definition: () =>
    patchVersion(kpiCard, 1, {
      options: z.strictObject({ [option]: schema }),
      optionLabels: {},
      valueLabels: {},
    }),
  problems: [
    { path: `/versions/1/options/${at}`, reason: "options_not_plain", params: { detail } },
  ],
});

/** A case of a type that does not pass through its options schema: kpi-card with that schema. */
const withOptions = (
  rule: string,
  name: string,
  options: z.ZodType,
  problem: { path: string; reason: string; params?: object },
): Case => ({
  rule,
  name,
  definition: () => patchVersion(kpiCard, 1, { options }),
  problems: [problem],
});

/** An approved node whose type changed, as a new version of Zod would. */
function plantedType(): z.ZodType {
  const node = z.string().default("a");
  Object.assign(node._zod.def.innerType._zod.def, { type: "nuevo" });
  return node;
}

/** An approved node with a field the list does not have, as a new version of Zod would. */
function plantedField(): z.ZodType {
  const node = z.boolean().default(false);
  Object.assign(node._zod.def.innerType._zod.def, { nuevo: true });
  return node;
}

/** A length check with a `when` of the author, written with the same text as Zod's. */
function plantedWhen(): z.ZodType {
  const node = z.string().max(5);
  const [check] = node._zod.def.checks ?? [];
  if (!check) throw new Error("max has a check");
  const own = check._zod.def.when;
  Object.assign(check._zod.def, { when: new Function(`return (${String(own)})`)() });
  return node.default("a");
}

/** The pattern Zod builds for `z.iso.date()`. */
function isoDatePattern(): RegExp {
  const pattern = z.iso.date()._zod.def.pattern;
  if (!pattern) throw new Error("iso date has a pattern");
  return pattern;
}

/** An object that names itself with a getter: the Zod 4 form of recursion. */
function recursiveByGetter(): z.ZodType {
  const node: z.ZodType = z.strictObject({
    get child(): z.ZodType {
      return node.nullable();
    },
  });
  return node;
}

const sixDefaults = z.strictObject({ w: z.number().min(5).default(1) });
type Tree = { child: Tree | null };
const tree: z.ZodType<Tree> = z.lazy(() => z.strictObject({ child: tree.nullable() }));

const dataDecl = () => {
  const data = kpi1().data;
  if (!data) throw new Error("kpi-card has data");
  return data;
};

const CASES: readonly Case[] = [
  {
    rule: "unknown_image",
    name: "una imagen que no es una opción (ADR 0212)",
    definition: () => patchVersion(kpiCard, 1, { images: ["logo"] }),
    problems: [{ path: "/versions/1/images/0", reason: "unknown_image" }],
  },
  {
    rule: "unknown_image",
    name: "una imagen que se repite (ADR 0212)",
    definition: () => patchVersion(kpiCard, 1, { images: ["format", "format"] }),
    problems: [{ path: "/versions/1/images/1", reason: "unknown_image" }],
  },
  {
    rule: "unaskable_option",
    name: "se pide preguntar una opción que no existe (ADR 0264)",
    definition: () => patchVersion(kpiCard, 1, { askOnAdd: { compare: ["logo"] } }),
    problems: [{ path: "/versions/1/askOnAdd/compare/0", reason: "unaskable_option" }],
  },
  {
    rule: "unaskable_option",
    name: "se pide preguntar dos veces la misma opción (ADR 0264)",
    definition: () => patchVersion(kpiCard, 1, { askOnAdd: { trend: ["format", "format"] } }),
    problems: [{ path: "/versions/1/askOnAdd/trend/1", reason: "unaskable_option" }],
  },
  {
    rule: "unknown_start_option",
    name: "a type that starts with an option it does not have (ADR 0369)",
    definition: () =>
      patchVersion(kpiCard, 1, { starts: { question: "figure", options: { logo: true } } }),
    problems: [{ path: "/versions/1/starts/options/logo", reason: "unknown_start_option" }],
  },
  {
    rule: "unknown_start_option",
    name: "a type that starts with a value its option does not have (ADR 0369)",
    definition: () =>
      patchVersion(kpiCard, 1, { starts: { question: "figure", options: { format: "roman" } } }),
    problems: [{ path: "/versions/1/starts/options/format", reason: "unknown_start_option" }],
  },
  {
    rule: "unanswerable_start",
    name: "a figure that says it answers how something goes over time (ADR 0369)",
    definition: () => patchVersion(kpiCard, 1, { starts: { question: "over_time" } }),
    problems: [{ path: "/versions/1/starts/question", reason: "unanswerable_start" }],
  },
  {
    rule: "unknown_frame_option",
    name: "a card that goes by an option that does not exist (ADR 0311)",
    definition: () => patchVersion(kpiCard, 1, { plainWhen: { option: "logo", is: "x" } }),
    problems: [{ path: "/versions/1/plainWhen", reason: "unknown_frame_option" }],
  },
  {
    rule: "bad_panel",
    name: "a panel with an option that does not exist (ADR 0329)",
    definition: () => patchVersion(kpiCard, 1, { panel: panelOf("format", "goal", "logo") }),
    problems: [{ path: "/versions/1/panel/sections/0/options/2", reason: "bad_panel" }],
  },
  ...(
    [
      ["its own slot", "slots", "value"],
      ["a slot that does not exist", "slots", "goal"],
      ["an option that is not a list", "options", "format"],
      ["a place that does not exist", "places", "marks.*.at"],
    ] as const
  ).map(
    ([name, key, one]): Case => ({
      rule: "bad_alongside",
      name: `what goes with the fields of a slot names ${name} (ADR 0388)`,
      definition: () => {
        const data = kpiCard.versions[1]?.data;
        if (!data?.slots.value) throw new Error("kpi-card has a value slot");
        const value = { ...data.slots.value, alongside: { [key]: [one] } };
        return patchVersion(kpiCard, 1, { data: { ...data, slots: { ...data.slots, value } } });
      },
      problems: [
        { path: `/versions/1/data/slots/value/alongside/${key}/0`, reason: "bad_alongside" },
      ],
    }),
  ),
  ...(
    [
      ["a slot that does not exist", "goal", 1],
      ["a slot of measures", "value", 1],
    ] as const
  ).map(
    ([name, slot, fields]): Case => ({
      rule: "bad_whole",
      name: `a whole that is cut by ${name} (ADR 0403)`,
      definition: () => {
        const data = kpiCard.versions[1]?.data;
        if (!data) throw new Error("kpi-card has data");
        return patchVersion(kpiCard, 1, { data: { ...data, wholes: { all: { [slot]: fields } } } });
      },
      problems: [{ path: `/versions/1/data/wholes/all/${slot}`, reason: "bad_whole" }],
    }),
  ),
  {
    rule: "option_out_of_panel",
    name: "an option nobody would find on screen (ADR 0329)",
    definition: () => patchVersion(kpiCard, 1, { panel: panelOf("format") }),
    problems: [{ path: "/versions/1/panel/sections/goal", reason: "option_out_of_panel" }],
  },
  {
    rule: "version_gap",
    name: "una versión salteada",
    definition: () => ({
      ...kpiCard,
      manifest: { ...kpiCard.manifest, version: 3 },
      versions: { 1: kpi1(), 3: kpi1() },
      upgrades: { 1: (p) => p, 2: (p) => p },
    }),
    problems: [{ path: "/versions/2", reason: "version_gap" }],
  },
  {
    rule: "version_mismatch",
    name: "el manifiesto dice otra versión",
    definition: () => ({ ...kpiCard, manifest: { ...kpiCard.manifest, version: 2 } }),
    problems: [{ path: "/manifest/version", reason: "version_mismatch", params: { expected: 1 } }],
  },
  {
    rule: "missing_upgrade",
    name: "dos versiones sin conversión",
    definition: () => ({ ...bar, upgrades: {} }),
    problems: [{ path: "/upgrades/1", reason: "missing_upgrade" }],
  },
  {
    rule: "unknown_upgrade",
    name: "una conversión que no lleva a ninguna versión",
    definition: () => ({ ...kpiCard, upgrades: { 1: (p) => p } }),
    problems: [{ path: "/upgrades/1", reason: "unknown_upgrade" }],
  },
  {
    rule: "not_a_function",
    name: "la carga no es una función",
    definition: () => ({ ...kpiCard, load: "componente" as unknown as WidgetDefinition["load"] }),
    problems: [{ path: "/load", reason: "not_a_function" }],
  },
  {
    rule: "options_not_strict_object",
    name: "opciones que descartan claves desconocidas",
    definition: () => patchVersion(kpiCard, 1, { options: z.object({}) }),
    problems: [{ path: "/versions/1/options", reason: "options_not_strict_object" }],
  },
  {
    rule: "options_not_plain",
    name: "una opción que se transforma",
    definition: () =>
      patchVersion(kpiCard, 1, {
        options: z.strictObject({ format: z.string().transform((s) => s.trim()) }),
        optionLabels: { format: { es: "Formato", en: "Format" } },
      }),
    problems: [
      {
        path: "/versions/1/options/format",
        reason: "options_not_plain",
        params: { detail: "transform" },
      },
    ],
  },
  {
    rule: "options_not_plain",
    name: "un objeto anidado que no es estricto",
    definition: () =>
      patchVersion(kpiCard, 1, {
        options: z.strictObject({ goal: z.object({ value: z.number() }).nullable().default(null) }),
        optionLabels: {},
      }),
    problems: [
      {
        path: "/versions/1/options/goal",
        reason: "options_not_plain",
        params: { detail: "not_strict" },
      },
    ],
  },
  {
    rule: "options_not_plain",
    name: "una revisión propia (refine)",
    definition: () =>
      patchVersion(kpiCard, 1, {
        options: z.strictObject({
          goal: z
            .number()
            .refine((n) => n > 0)
            .default(1),
        }),
        optionLabels: {},
      }),
    problems: [
      {
        path: "/versions/1/options/goal",
        reason: "options_not_plain",
        params: { detail: "refine" },
      },
    ],
  },
  // Details of `options_not_plain` that had no case (review observation).
  notPlain(
    "una opción que convierte el valor (coerce)",
    "goal",
    z.coerce.number().default(1),
    "coerce",
  ),
  notPlain("una opción que reescribe el valor", "note", z.string().trim().default(""), "rewrite"),
  notPlain("un esquema recursivo", "tree", tree.nullable().default(null), "recursive"),
  notPlain("un valor de reemplazo si no pasa (catch)", "goal", z.number().catch(1), "catch"),
  notPlain(
    "un valor por defecto que se valida (prefault)",
    "goal",
    z.number().prefault(1),
    "prefault",
  ),
  notPlain("una fecha de JavaScript", "day", z.date().nullable().default(null), "not_json"),
  notPlain(
    "un mapa de JavaScript",
    "index",
    z.map(z.string(), z.number()).default(new Map()),
    "not_json",
  ),
  // Serious 2: only approved patterns and formats (ADR 0157, «Changes after the review»).
  notPlain(
    "un patrón que no está aprobado, que tarda el doble con cada carácter",
    "t",
    z
      .string()
      .regex(/^(a+)+$/)
      .default("a"),
    "pattern",
  ),
  notPlain(
    "un patrón aprobado con banderas",
    "t",
    z.string().regex(new RegExp(PAGE_NAME_PATTERN.source, "i")).default("a"),
    "pattern",
  ),
  notPlain(
    "un patrón en la clave de un mapa",
    "m",
    z.record(z.string().regex(/^(a|a)*$/), z.number()).default({}),
    "pattern",
  ),
  notPlain(
    "un patrón dentro de una lista de objetos",
    "rows",
    z.array(z.strictObject({ code: z.string().regex(/^x+$/) })).default([]),
    "pattern",
    "rows/*/code",
  ),
  notPlain(
    "un patrón armado con partes (templateLiteral)",
    "code",
    z.templateLiteral(["id-", z.number()]).default("id-1"),
    "pattern",
  ),
  notPlain(
    "un formato de Zod con su patrón cambiado",
    "day",
    // Zod's types do not offer it, but the library accepts it: the contract looks at what runs.
    z.iso.date({ pattern: /^(\d+)+$/ } as Parameters<typeof z.iso.date>[0]).default("2026-01-01"),
    "pattern",
  ),
  notPlain(
    "una fecha y hora con una precisión que no está aprobada",
    "at",
    z.iso.datetime({ precision: 3 }).nullable().default(null),
    "pattern",
  ),
  notPlain("un formato que no está aprobado", "mail", z.email().nullable().default(null), "format"),
  notPlain(
    "una dirección de cualquier protocolo",
    "link",
    z.url().nullable().default(null),
    "format",
  ),
  notPlain(
    "una dirección web, que recorta el valor",
    "link",
    z.httpUrl().nullable().default(null),
    "format",
  ),
  notPlain(
    "una revisión de texto que es un patrón (startsWith)",
    "note",
    z.string().startsWith("a").default("a"),
    "format",
  ),
  // Second review: everything with an allow list. A node or a field not in the list does not pass,
  // even if nobody named it as forbidden.
  {
    ...notPlain(
      "una transformación que no es transform (z.success)",
      "t",
      z.success(z.string()),
      "node",
    ),
    problems: [
      {
        path: "/versions/1/options/t",
        reason: "options_not_plain",
        params: { detail: "node", node: "success" },
      },
    ],
  },
  {
    // Minor 1 of the second review: the page gave `unknown_field` to a valid value.
    ...notPlain(
      "una intersección",
      "sort",
      z
        .intersection(
          z.record(z.literal("kind"), z.literal("field")),
          z.record(z.literal("field"), z.string()),
        )
        .nullable()
        .default(null),
      "node",
    ),
    problems: [
      {
        path: "/versions/1/options/sort",
        reason: "options_not_plain",
        params: { detail: "node", node: "intersection" },
      },
    ],
  },
  {
    ...notPlain("un tipo de nodo que la lista no conoce", "t", plantedType(), "node"),
    problems: [
      {
        path: "/versions/1/options/t",
        reason: "options_not_plain",
        params: { detail: "node", node: "nuevo" },
      },
    ],
  },
  {
    ...notPlain("un campo que la lista no conoce", "t", plantedField(), "field"),
    problems: [
      {
        path: "/versions/1/options/t",
        reason: "options_not_plain",
        params: { detail: "field", field: "nuevo" },
      },
    ],
  },
  {
    ...notPlain(
      "una unión exclusiva (z.xor)",
      "t",
      z.xor([z.number(), z.string()]).default(1),
      "node",
    ),
    problems: [
      {
        path: "/versions/1/options/t",
        reason: "options_not_plain",
        params: { detail: "node", node: "union/exclusive" },
      },
    ],
  },
  {
    ...notPlain(
      "un número que no es finito",
      "t",
      z.number().max(Number.POSITIVE_INFINITY).default(1),
      "value",
    ),
    problems: [
      {
        path: "/versions/1/options/t",
        reason: "options_not_plain",
        params: { detail: "value", field: "value" },
      },
    ],
  },
  {
    // Serious 1: a `when` of the author, even with the same text as Zod's. The function itself is
    // compared, not its text.
    ...notPlain("un when del autor con el texto del de Zod", "t", plantedWhen(), "value"),
    problems: [
      {
        path: "/versions/1/options/t",
        reason: "options_not_plain",
        params: { detail: "value", field: "when" },
      },
    ],
  },
  notPlain(
    // Serious 1: a format made with `z.stringFormat` is another constructor, even if it is called
    // `date` and carries the approved pattern: it validates with a function.
    "un formato propio con el nombre y el patrón de uno aprobado",
    "day",
    z.stringFormat("date", isoDatePattern()).nullable().default(null),
    "format",
  ),
  notPlain(
    "un formato propio hecho con una función",
    "code",
    z.stringFormat("code", (v) => v.length > 0).default("a"),
    "format",
  ),
  notPlain(
    "un esquema recursivo sin lazy, con un getter",
    "tree",
    recursiveByGetter().nullable().default(null),
    "recursive",
    "tree/child",
  ),
  notPlain(
    "un mapa que deja pasar las claves que no son de su lista",
    "m",
    z.looseRecord(z.enum(["a"]), z.number()).default({ a: 1 }),
    "not_strict",
  ),
  {
    rule: "options_not_plain",
    name: "un patrón que no está aprobado da el camino de su opción",
    definition: () =>
      patchVersion(kpiCard, 1, {
        options: z.strictObject({
          spec: z
            .strictObject({
              layers: z.array(z.strictObject({ id: z.string().regex(/^(ab|a)*$/) })),
            })
            .nullable()
            .default(null),
        }),
      }),
    problems: [
      {
        path: "/versions/1/options/spec/layers/*/id",
        reason: "options_not_plain",
        params: { detail: "pattern" },
      },
    ],
  },
  {
    rule: "option_without_default",
    name: "una opción optativa sin valor por defecto",
    definition: () =>
      patchVersion(kpiCard, 1, { options: z.strictObject({ goal: z.number().optional() }) }),
    problems: [{ path: "/versions/1/options/goal", reason: "option_without_default" }],
  },
  {
    rule: "bad_default",
    name: "un valor por defecto que no pasa su esquema",
    definition: () =>
      patchVersion(kpiCard, 1, { options: z.strictObject({ goal: z.number().min(5).default(1) }) }),
    problems: [{ path: "/versions/1/options/goal", reason: "bad_default" }],
  },
  // Minor 1: the key may be missing even though the outer node is not `optional`.
  withOptions(
    "option_without_default",
    "una opción optativa y nula sin valor por defecto",
    z.strictObject({ goal: z.number().optional().nullable() }),
    { path: "/versions/1/options/goal", reason: "option_without_default" },
  ),
  withOptions(
    "option_without_default",
    "una unión con una rama optativa",
    z.strictObject({ goal: z.union([z.number(), z.string().optional()]) }),
    { path: "/versions/1/options/goal", reason: "option_without_default" },
  ),
  withOptions(
    "option_without_default",
    "una opción optativa y de solo lectura",
    z.strictObject({ goal: z.number().optional().readonly() }),
    { path: "/versions/1/options/goal", reason: "option_without_default" },
  ),
  // Minor 2: a default value at any level.
  withOptions(
    "bad_default",
    "un valor por defecto anidado que no pasa su esquema",
    z.strictObject({ cols: z.array(sixDefaults).default([]) }),
    { path: "/versions/1/options/cols/*/w", reason: "bad_default" },
  ),
  // Minor 5: the forms the page reads as a reference.
  withOptions(
    "reserved_shape",
    "un objeto con kind y field que no es una referencia",
    z.strictObject({
      sort: z
        .strictObject({ kind: z.enum(["field", "manual"]), field: z.string() })
        .nullable()
        .default(null),
    }),
    { path: "/versions/1/options/sort", reason: "reserved_shape", params: { shape: "field" } },
  ),
  withOptions(
    "reserved_shape",
    "un objeto con kind y name, con otra clave que puede faltar",
    z.strictObject({
      scope: z
        .strictObject({ kind: z.string(), name: z.string(), note: z.string().optional() })
        .nullable()
        .default(null),
    }),
    { path: "/versions/1/options/scope", reason: "reserved_shape", params: { shape: "variable" } },
  ),
  withOptions(
    "reserved_shape",
    "un mapa de textos, que acepta { kind: field, field: field }",
    z.strictObject({ names: z.record(z.string(), z.string()).default({}) }),
    { path: "/versions/1/options/names", reason: "reserved_shape", params: { shape: "field" } },
  ),
  // `z.unknown()` and `z.any()` accept any value, also a reference: they are not in the list.
  withOptions(
    "options_not_plain",
    "una opción que acepta cualquier valor",
    z.strictObject({ extra: z.unknown() }),
    {
      path: "/versions/1/options/extra",
      reason: "options_not_plain",
      params: { detail: "node", node: "unknown" },
    },
  ),
  withOptions(
    "options_not_plain",
    "una opción de cualquier tipo (any)",
    z.strictObject({ extra: z.any() }),
    {
      path: "/versions/1/options/extra",
      reason: "options_not_plain",
      params: { detail: "node", node: "any" },
    },
  ),
  withOptions(
    "reserved_shape",
    "una referencia marcada a mano, distinta de la de la función",
    z.strictObject({
      field: z
        .strictObject({ kind: z.literal("field"), field: z.string() })
        .meta({ widgetReference: "field" })
        .nullable()
        .default(null),
    }),
    { path: "/versions/1/options/field", reason: "reserved_shape", params: { shape: "field" } },
  ),
  // Labels of the values of a closed list (review observation, decided).
  {
    // Minor 4 of the second review: the keys of a closed-list map are also values the F3 panel
    // shows.
    rule: "missing_label",
    name: "una clave de un mapa de lista cerrada sin etiqueta",
    definition: () =>
      patchVersion(kpiCard, 1, {
        options: z.strictObject({
          span: z
            .record(z.enum(["phone", "desktop"]), z.number())
            .default({ phone: 1, desktop: 2 }),
        }),
        valueLabels: { span: { desktop: { es: "Escritorio", en: "Desktop" } } },
      }),
    problems: [{ path: "/versions/1/valueLabels/span/phone", reason: "missing_label" }],
  },
  {
    rule: "missing_label",
    name: "un valor de una lista cerrada sin etiqueta",
    definition: () => {
      const { currency: _currency, ...rest } = kpi1().valueLabels.format ?? {};
      return patchVersion(kpiCard, 1, { valueLabels: { format: rest } });
    },
    problems: [{ path: "/versions/1/valueLabels/format/currency", reason: "missing_label" }],
  },
  {
    rule: "unknown_label",
    name: "una etiqueta de un valor que la lista no tiene",
    definition: () =>
      patchVersion(kpiCard, 1, {
        valueLabels: {
          format: { ...kpi1().valueLabels.format, euros: { es: "Euros", en: "Euros" } },
        },
      }),
    problems: [{ path: "/versions/1/valueLabels/format/euros", reason: "unknown_label" }],
  },
  {
    rule: "missing_label",
    name: "una opción sin etiqueta",
    definition: () => {
      const { format: _format, ...rest } = kpi1().optionLabels;
      return patchVersion(kpiCard, 1, { optionLabels: rest });
    },
    problems: [{ path: "/versions/1/optionLabels/format", reason: "missing_label" }],
  },
  {
    rule: "unknown_label",
    name: "una etiqueta de una opción que no existe",
    definition: () =>
      patchVersion(kpiCard, 1, {
        optionLabels: { ...kpi1().optionLabels, color: { es: "Color", en: "Color" } },
      }),
    problems: [{ path: "/versions/1/optionLabels/color", reason: "unknown_label" }],
  },
  {
    rule: "min_over_max",
    name: "una ranura con el mínimo sobre el máximo",
    definition: () => {
      const data = dataDecl();
      const value = data.slots.value;
      if (!value) throw new Error("kpi-card has a value slot");
      return patchVersion(kpiCard, 1, {
        data: { ...data, slots: { value: { ...value, min: 2 } } },
      });
    },
    problems: [
      { path: "/versions/1/data/slots/value/min", reason: "min_over_max", params: { maximum: 1 } },
    ],
  },
  {
    rule: "min_over_max",
    name: "un tamaño mínimo sobre el recomendado",
    definition: () => {
      const size = kpi1().size;
      return patchVersion(kpiCard, 1, {
        size: { ...size, desktop: { min: { w: 6, h: 2 }, recommended: { w: 4, h: 2 } } },
      });
    },
    problems: [
      { path: "/versions/1/size/desktop/min/w", reason: "min_over_max", params: { maximum: 4 } },
    ],
  },
  {
    rule: "bad_area_option",
    name: "áreas que salen de una opción que no es una lista",
    definition: () =>
      patchVersion(tabs, 1, { areas: { kind: "option", option: "sticky", key: "id" } }),
    problems: [{ path: "/versions/1/areas/option", reason: "bad_area_option" }],
  },
  {
    rule: "bad_area_option",
    name: "áreas de una opción cuya clave no tiene el patrón de los nombres (menor 6)",
    definition: () =>
      patchVersion(tabs, 1, {
        options: z.strictObject({
          tabs: z
            .array(z.strictObject({ id: z.string().min(1).max(40), label: z.string().max(200) }))
            .min(1)
            .max(20),
        }),
      }),
    problems: [{ path: "/versions/1/areas/option", reason: "bad_area_option" }],
  },
  {
    rule: "reserved_type_name",
    name: "un tipo de afuera sin autor",
    definition: () => ({ ...kpiCard, manifest: { ...kpiCard.manifest, type: "x-medidor" } }),
    problems: [
      { path: "/manifest/type", reason: "reserved_type_name", params: { origin: "external" } },
    ],
  },
  {
    rule: "structure",
    name: "más eventos que el tope",
    definition: () => {
      const events = Object.fromEntries(
        Array.from({ length: 21 }, (_, i) => [
          `e${i}`,
          { label: { es: "E", en: "E" }, point: false, value: [] },
        ]),
      );
      return patchVersion(kpiCard, 1, { events });
    },
    problems: [{ path: "/versions/1/events", reason: "too_many", params: { maximum: 20 } }],
  },
  {
    rule: "not_a_function",
    name: "una conversión que no es una función",
    definition: () => ({
      ...bar,
      upgrades: { 1: "convertir" as unknown as WidgetDefinition["upgrades"][number] },
    }),
    problems: [{ path: "/upgrades/1", reason: "not_a_function" }],
  },
  {
    rule: "version_gap",
    name: "una versión sobre el tope",
    definition: () => ({ ...kpiCard, versions: { 1: kpi1(), 1001: kpi1() } }),
    problems: [{ path: "/versions/1001", reason: "version_gap" }],
  },
  {
    rule: "structure",
    name: "un tipo con un nombre fuera del patrón",
    definition: () => ({ ...kpiCard, manifest: { ...kpiCard.manifest, type: "Tarjeta KPI" } }),
    problems: [
      {
        path: "/manifest/type",
        reason: "bad_format",
        params: { format: "regex", pattern: "/^[a-z][a-z0-9-]{0,39}$/" },
      },
    ],
  },
  {
    rule: "structure",
    name: "una ranura sin papel",
    definition: () => {
      const data = dataDecl();
      const value = data.slots.value;
      if (!value) throw new Error("kpi-card has a value slot");
      return patchVersion(kpiCard, 1, {
        data: { ...data, slots: { value: { ...value, roles: [] } } },
      });
    },
    problems: [
      {
        path: "/versions/1/data/slots/value/roles",
        reason: "too_few",
        params: { minimum: 1, inclusive: true },
      },
    ],
  },
  {
    rule: "structure",
    name: "más ranuras de las que el documento admite",
    definition: () => {
      const data = dataDecl();
      const value = data.slots.value;
      if (!value) throw new Error("kpi-card has a value slot");
      const slots = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`s${i}`, value]));
      return patchVersion(kpiCard, 1, { data: { ...data, slots } });
    },
    problems: [{ path: "/versions/1/data/slots", reason: "too_many", params: { maximum: 20 } }],
  },
  {
    rule: "missing_frozen",
    name: "una versión sin copia congelada",
    definition: () => kpiCard,
    harness: (d) => harnessFor(d, { frozen: {} }),
    problems: [{ path: "/frozen/1", reason: "missing_frozen" }],
  },
  {
    rule: "unknown_frozen",
    name: "una copia congelada de una versión que no existe",
    definition: () => kpiCard,
    harness: (d) => harnessFor(d, { frozen: { ...mockHarness(d).frozen, 2: {} } }),
    problems: [{ path: "/frozen/2", reason: "unknown_frozen" }],
  },
  {
    rule: "frozen_mismatch",
    name: "una versión publicada que cambió su valor por defecto",
    definition: () =>
      patchVersion(kpiCard, 1, {
        options: z.strictObject({
          format: z.enum(["number", "currency", "percent"]).default("currency"),
          goal: z.number().nullable().default(null),
        }),
      }),
    problems: [{ path: "/versions/1", reason: "frozen_mismatch" }],
  },
  {
    rule: "frozen_mismatch",
    name: "una versión publicada que cambió el máximo de una ranura",
    definition: () => {
      const data = dataDecl();
      const value = data.slots.value;
      if (!value) throw new Error("kpi-card has a value slot");
      return patchVersion(kpiCard, 1, {
        data: { ...data, slots: { value: { ...value, max: 2 } } },
      });
    },
    problems: [{ path: "/versions/1", reason: "frozen_mismatch" }],
  },
  {
    rule: "frozen_mismatch",
    name: "una versión publicada cuya fecha y hora pasa a ser una fecha",
    definition: () =>
      patchVersion(kpiCard, 1, {
        options: z.strictObject({ at: z.iso.date().nullable().default(null) }),
      }),
    harness: () => {
      const was = patchVersion(kpiCard, 1, {
        options: z.strictObject({ at: z.iso.datetime().nullable().default(null) }),
      }).versions[1];
      const example = MOCK_EXAMPLES["kpi-card"]?.[1]?.basic;
      if (!was || !example) throw new Error("kpi-card has version 1 and an example");
      return {
        frozen: { 1: freezeVersion(was) },
        examples: { 1: { basic: { parts: { ...example.parts, options: {} } } } },
      };
    },
    problems: [{ path: "/versions/1", reason: "frozen_mismatch" }],
  },
  {
    rule: "options_not_plain",
    name: "una opción cuyo `.meta()` pisa lo que dice su JSON Schema",
    definition: () =>
      patchVersion(kpiCard, 1, {
        options: z.strictObject({ note: z.string().max(5).meta({ maxLength: 100 }).default("") }),
      }),
    problems: [
      { path: "/versions/1/options/note", reason: "options_not_plain", params: { detail: "meta" } },
    ],
  },
  {
    rule: "options_not_plain",
    name: "un formato propio, que valida con una función",
    definition: () =>
      patchVersion(kpiCard, 1, {
        options: z.strictObject({
          code: z.stringFormat("code", (value) => value.length === 3).default("abc"),
        }),
      }),
    problems: [
      {
        path: "/versions/1/options/code",
        reason: "options_not_plain",
        params: { detail: "format" },
      },
    ],
  },
  {
    rule: "missing_example",
    name: "una versión sin ejemplos",
    definition: () => kpiCard,
    harness: (d) => harnessFor(d, { examples: {} }),
    problems: [{ path: "/examples/1", reason: "missing_example" }],
  },
  {
    rule: "example",
    name: "un ejemplo con una opción fuera de la lista",
    definition: () => kpiCard,
    harness: (d) =>
      harnessFor(d, {
        examples: {
          1: {
            basic: {
              parts: {
                ...(MOCK_EXAMPLES["kpi-card"]?.[1]?.basic?.parts ?? { options: {} }),
                options: { format: "euros" },
              },
            },
          },
        },
      }),
    problems: [
      {
        path: "/examples/1/basic/parts/options/format",
        reason: "not_allowed",
        params: { allowed: ["number", "currency", "percent"] },
      },
    ],
  },
  {
    rule: "missing_upgraded_example",
    name: "un ejemplo de la versión 1 sin su par en la 2",
    definition: () => bar,
    harness: (d) => {
      const examples = MOCK_EXAMPLES.bar ?? {};
      const other = examples[2]?.basic;
      if (!other) throw new Error("bar has an example in version 2");
      return harnessFor(d, { examples: { 1: examples[1] ?? {}, 2: { otro: other } } });
    },
    problems: [{ path: "/examples/2/basic", reason: "missing_upgraded_example" }],
  },
  {
    rule: "upgrade_mismatch",
    name: "la conversión no da el par del ejemplo",
    definition: () => ({
      ...bar,
      upgrades: { 1: (p) => ({ ...p, options: { ...p.options, stacked: true } }) },
    }),
    problems: [{ path: "/examples/2/basic/parts", reason: "upgrade_mismatch" }],
  },
  {
    rule: "upgrade_failed",
    name: "la conversión lanza",
    definition: () => ({
      ...bar,
      upgrades: {
        1: () => {
          throw new Error("rota");
        },
      },
    }),
    // Minor 4: a single problem. Step 3 validates the example in its version, without converting.
    problems: [{ path: "/upgrades/1", reason: "upgrade_failed", params: { example: "basic" } }],
  },
  {
    rule: "area_removed",
    name: "la conversión le quita un área a un contenedor",
    definition: () => {
      const v1 = tabs.versions[1];
      if (!v1) throw new Error("tabs has version 1");
      return {
        ...tabs,
        manifest: { ...tabs.manifest, version: 2 },
        versions: { 1: v1, 2: v1 },
        upgrades: {
          1: (p) => ({
            ...p,
            options: { ...p.options, tabs: [{ id: "general", label: "General" }] },
          }),
        },
      };
    },
    harness: (d) =>
      harnessFor(d, {
        frozen: { 1: mockHarness(tabs).frozen[1], 2: mockHarness(tabs).frozen[1] },
        examples: {
          ...(MOCK_EXAMPLES.tabs ?? {}),
          2: { basic: { parts: { options: { tabs: [{ id: "general", label: "General" }] } } } },
        },
      }),
    problems: [
      {
        path: "/examples/2/basic/parts/options",
        reason: "area_removed",
        params: { area: "resumen" },
      },
    ],
  },
  {
    rule: "load_failed",
    name: "el componente no carga",
    definition: () => ({ ...kpiCard, load: () => Promise.reject(new Error("no está")) }),
    problems: [{ path: "/load", reason: "load_failed", params: { detail: "rejected" } }],
  },
  {
    rule: "load_failed",
    name: "el componente no llega dentro del plazo",
    definition: () => ({ ...kpiCard, load: () => new Promise<never>(() => undefined) }),
    harness: (d) => harnessFor(d, { loadTimeoutMs: 20 }),
    problems: [{ path: "/load", reason: "load_failed", params: { detail: "timeout" } }],
  },
  {
    rule: "load_failed",
    name: "el componente llega vacío",
    definition: () => ({ ...kpiCard, load: () => Promise.resolve(undefined) }),
    problems: [{ path: "/load", reason: "load_failed", params: { detail: "empty" } }],
  },
];

describe("suite de contrato de widget", () => {
  it.each(MOCK_WIDGETS.map((d) => [d.manifest.type, d] as const))(
    "el tipo de mentira %s la pasa",
    async (_type, definition) => {
      expect(await checkWidgetContract(definition, mockHarness(definition))).toEqual([]);
    },
  );

  it.each(CASES.map((c) => [c.rule, c.name, c] as const))("%s: %s", async (_rule, _name, c) => {
    const definition = c.definition();
    const harness = c.harness ? c.harness(definition) : mockHarness(definition);
    const problems = await checkWidgetContract(definition, harness);
    expect(c.problems).toHaveLength(1);
    expect(problems.map(({ path, reason }) => ({ path, reason }))).toEqual(
      c.problems.map(({ path, reason }) => ({ path, reason })),
    );
    c.problems.forEach((expected, i) => {
      if (expected.params) expect(problems[i]?.params).toEqual(expected.params);
    });
  });

  it("tiene al menos un caso por cada regla, y ningún caso de una regla que no existe", () => {
    const rules = new Set<string>([...WIDGET_DEFINITION_REASONS, ...WIDGET_SUITE_REASONS]);
    const covered = new Set(CASES.map((c) => c.rule));
    expect([...rules].filter((r) => !covered.has(r))).toEqual([]);
    const others = new Set(["structure", "example"]);
    expect([...covered].filter((r) => !rules.has(r) && !others.has(r))).toEqual([]);
  });

  /**
   * A schema with each node of the closed list and each field it may have, with what is approved
   * and nothing else. If a Zod version adds a field to one of these nodes, renames it or stops
   * putting it, the test below fails by itself: it does not depend on enumerating what Zod offers.
   */
  const msg = { error: "no" } as const;
  const cut = { error: "no", abort: true } as const;
  const approvedEverything = () =>
    z.strictObject({
      text: z
        .string(msg)
        .min(1, cut)
        .max(9, cut)
        .length(3, cut)
        .regex(PAGE_NAME_PATTERN, cut)
        .default("abc"),
      day: z.iso.date(msg).nullable().default(null),
      at: z.iso
        .datetime({ offset: true, local: true, ...msg })
        .nullable()
        .default(null),
      amount: z.number(msg).gt(0, cut).lt(100, cut).multipleOf(5, cut).default(5),
      count: z.int(msg).min(1).default(1),
      whole: z.number().int().default(1),
      flag: z.boolean(msg).default(false),
      none: z.null(msg).default(null),
      level: z.enum(["low", "high"], msg).default("low"),
      code: z.enum({ one: 1, two: 2 }).default(1),
      lit: z.literal(["x", 1, true, null], msg).default("x"),
      list: z.array(z.boolean(), msg).min(1).max(3).length(2).readonly().default([true, false]),
      pair: z.tuple([z.number(), z.string()], z.boolean(), msg).default([0, "a"]),
      single: z.tuple([z.number()]).default([0]),
      sizes: z
        .record(z.enum(["phone", "desktop"]), z.number(), msg)
        .default({ phone: 1, desktop: 2 }),
      either: z.union([z.number(), z.string().max(3)], msg).default(1),
      layer: z
        .discriminatedUnion(
          "type",
          [
            z.strictObject({ type: z.literal("a"), n: z.number() }),
            z.strictObject({ type: z.literal("b"), s: z.string() }),
          ],
          msg,
        )
        .default({ type: "a", n: 1 }),
      nested: z
        .strictObject(
          { inner: z.string().optional().nonoptional(msg), nothing: z.never(msg).optional() },
          msg,
        )
        .nullable()
        .default(null),
      field: optionFieldRef().nullable().default(null),
      variable: optionVariableRef().nullable().default(null),
      titled: z.string().meta({ title: "Título", description: "Un texto" }).default(""),
    });

  /** Each node of a Zod schema, with the fields its definition brings. */
  const nodesUsed = (schema: z.ZodType): Record<string, string[]> => {
    const used = new Map<string, Set<string>>();
    const seen = new Set<object>();
    const visit = (value: unknown): void => {
      if (value === null || typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      const def =
        value instanceof z.ZodType || value instanceof z.core.$ZodCheck ? value._zod.def : null;
      if (!def) {
        for (const item of Object.values(value)) visit(item);
        return;
      }
      const record: Record<string, unknown> = { ...def };
      const kind = optionNodeKind(record);
      const fields = used.get(kind) ?? new Set<string>();
      for (const key of Object.keys(record)) fields.add(key);
      used.set(kind, fields);
      for (const [key, child] of Object.entries(record)) if (key !== "defaultValue") visit(child);
    };
    visit(schema);
    return Object.fromEntries([...used].map(([kind, fields]) => [kind, [...fields].sort()]));
  };

  it("el esquema con todo lo aprobado pasa, y usa cada nodo y cada campo de la lista cerrada", () => {
    const options = approvedEverything();
    expect(checkWidgetDefinition(patchVersion(kpiCard, 1, { options }))).toEqual([]);
    expect(nodesUsed(options)).toEqual(WIDGET_OPTION_NODES);
  });

  it("el esquema armado desde las reglas dice y valida lo mismo que el original", () => {
    const options = approvedEverything();
    const copy = copyOptionSchema(options);
    expect(freezeOptionRules(copy)).toEqual(freezeOptionRules(options));
    expect(freezeOptions(copy)).toEqual(freezeOptions(options));
    for (const value of [
      {},
      { text: "ab" },
      { text: "Abc" },
      { amount: 7 },
      { count: 0 },
      { at: "2026-11-25T10:00:00" },
      { day: "2026-02-30" },
      { list: [true] },
      { pair: [1, "b", true, false] },
      { sizes: { phone: 1 } },
      { layer: { type: "b", s: "x" } },
      { layer: { type: "c" } },
      { nested: { inner: "x" } },
      { nested: { inner: "x", nothing: 1 } },
      { field: { kind: "field", field: "venta" } },
      { extra: 1 },
    ]) {
      const a = options.safeParse(value);
      const b = copy.safeParse(value);
      expect([b.success, b.error?.issues.map((i) => [i.path, i.code])]).toEqual([
        a.success,
        a.error?.issues.map((i) => [i.path, i.code]),
      ]);
      if (a.success && b.success) expect(b.data).toEqual(a.data);
    }
  });

  it("un campo planta en un nodo aprobado, aunque sea una expresión, no pasa", () => {
    // A regular expression can only go in a `pattern` field of the list: elsewhere it is a field
    // the list does not have.
    const level = z.number().default(1);
    Object.assign(level._zod.def.innerType._zod.def, { pattern: /^(a+)+$/ });
    const options = z.strictObject({ level });
    expect(checkWidgetDefinition(patchVersion(kpiCard, 1, { options }))).toEqual([
      {
        path: "/versions/1/options/level",
        reason: "options_not_plain",
        params: { detail: "field", field: "pattern" },
      },
    ]);
  });

  it("si el esquema armado no da las mismas reglas, la definición no pasa (cannot_copy)", () => {
    // With Zod 4.6.7 building a node from its definition leaves it the same. A version that changes
    // it on building (here, simulated) would make something other than the frozen copy validate: it
    // does not get in.
    const construct = Reflect.construct;
    const spy = vi.spyOn(Reflect, "construct").mockImplementation((target, args, newTarget) => {
      const node: unknown = construct(target, args, newTarget ?? target);
      if (target === z.core.$ZodCheckMaxLength && node instanceof z.core.$ZodCheck) {
        Object.assign(node._zod.def, { maximum: 6 });
      }
      return node;
    });
    try {
      const options = z.strictObject({ t: z.string().max(5).default("a") });
      expect(checkWidgetDefinition(patchVersion(kpiCard, 1, { options }))).toEqual([
        {
          path: "/versions/1/options",
          reason: "options_not_plain",
          params: { detail: "cannot_copy" },
        },
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it("un nodo aprobado con otro constructor no pasa la definición (cannot_copy)", () => {
    // The same definition with another constructor validates something else, and neither the rules
    // nor the JSON Schema say so: the constructor has to be that of the list.
    const flag = z.boolean().default(false);
    Object.defineProperty(flag._zod.def.innerType._zod, "constr", { value: z.ZodNumber });
    const options = z.strictObject({ flag });
    expect(checkWidgetDefinition(patchVersion(kpiCard, 1, { options }))).toEqual([
      {
        path: "/versions/1/options/flag",
        reason: "options_not_plain",
        params: { detail: "cannot_copy" },
      },
    ]);
  });

  /** A schema of each approved pattern and format, with a value that passes it. */
  const APPROVED: readonly (readonly [string, z.ZodType, string])[] = [
    ...Object.entries(WIDGET_OPTION_PATTERNS).map(
      ([name, pattern]) => [`patrón ${name}`, z.string().regex(pattern), "resumen"] as const,
    ),
    ["date", z.iso.date(), "2026-11-25"],
    ...[false, true].flatMap((offset) =>
      [false, true].map(
        (local) =>
          [
            `datetime offset=${offset} local=${local}`,
            z.iso.datetime({ offset, local }),
            "2026-11-25T10:00:00Z",
          ] as const,
      ),
    ),
  ];

  it("el comentario de los patrones de core no nombra formatos: apunta a la lista", () => {
    // Minor 5 of the second review: it said the contract accepts a web address, and it does not. No
    // check looks at code comments, so this one looks at that one.
    const text = readFileSync(
      new URL("../../core/src/widget-option-patterns.ts", import.meta.url),
      "utf8",
    );
    expect(text).toContain("`WIDGET_OPTION_FORMATS`");
    expect(text).not.toMatch(/direcci[oó]n|\burl\b/i);
  });

  it("cada formato aprobado tiene su caso", () => {
    const covered = new Set(APPROVED.map(([name]) => name.split(" ")[0]));
    expect(WIDGET_OPTION_FORMATS.filter((f) => !covered.has(f))).toEqual([]);
  });

  it.each(APPROVED)("un patrón aprobado pasa la definición y valida: %s", (_name, schema, ok) => {
    const options = z.strictObject({ value: schema.nullable().default(null) });
    const definition = patchVersion(kpiCard, 1, { options });
    expect(checkWidgetDefinition(definition)).toEqual([]);
    expect(options.safeParse({ value: ok }).success).toBe(true);
  });

  it("la copia congelada cambia con lo que el JSON Schema no dice: si una revisión corta las demás", () => {
    const frozen = (abort: boolean) => {
      const options = z.strictObject({ t: z.string().min(1, { abort }).max(9).default("a") });
      const version = patchVersion(kpiCard, 1, { options }).versions[1];
      if (!version) throw new Error("kpi-card has version 1");
      return freezeVersion(version);
    };
    const on = JSON.stringify(frozen(true));
    const off = JSON.stringify(frozen(false));
    expect(on).not.toEqual(off);
    // The only difference is the flag: with it changed, the two copies are the same text, and the
    // JSON Schema is the same in both.
    expect(on.split('"abort":true').length).toBe(2);
    expect(on.replace('"abort":true', '"abort":false')).toEqual(off);
    expect((frozen(true) as { options: unknown }).options).toEqual(
      (frozen(false) as { options: unknown }).options,
    );
  });

  it("con UPDATE_SCHEMAS=1 el arnés escribe las copias que faltan, y nunca pisa una", () => {
    // Minor 7: the comment said they were written that way, and nothing read the variable.
    const dir = mkdtempSync(join(tmpdir(), "mixto-widgets-"));
    try {
      expect(mockHarness(bar, { env: {}, dir }).frozen).toEqual({});
      expect(readdirSync(dir)).toEqual([]);
      const harness = mockHarness(bar, { env: { UPDATE_SCHEMAS: "1" }, dir });
      expect(readdirSync(dir).sort()).toEqual(["bar.v1.json", "bar.v2.json"]);
      expect(harness.frozen).toEqual(mockHarness(bar).frozen);
      // A second time writes nothing: the copy already there stays as it was.
      const changed = patchVersion(bar, 2, { ...labelled(z.strictObject({})) });
      expect(mockHarness(changed, { env: { UPDATE_SCHEMAS: "1" }, dir }).frozen).toEqual(
        mockHarness(bar).frozen,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("un valor por defecto que lanza al revisarlo no pasa la definición (cannot_freeze)", () => {
    const options = z.strictObject({
      goal: z.number().default(() => {
        throw new Error("sin valor");
      }),
    });
    const definition = patchVersion(kpiCard, 1, { options, optionLabels: {}, valueLabels: {} });
    expect(checkWidgetDefinition(definition)).toEqual([
      {
        path: "/versions/1/options/goal",
        reason: "options_not_plain",
        params: { detail: "cannot_freeze" },
      },
    ]);
  });

  // Third review: reading the author's schema is a boundary. Nothing the author puts in a node
  // makes the check throw, and what the list cannot see does not pass.
  const boom = (): never => {
    throw new Error("del autor");
  };
  /** The problems of an options schema, without the label ones. */
  const optionProblemsOf = (options: unknown) =>
    checkWidgetDefinition({
      ...kpiCard,
      versions: { 1: { ...kpiCard.versions[1], options, optionLabels: {}, valueLabels: {} } },
    }).filter((p) => p.reason !== "missing_label");
  const notPlainAt = (path: string, detail: string, extra: Record<string, string> = {}) => ({
    path: `/versions/1/options${path}`,
    reason: "options_not_plain",
    params: { detail, ...extra },
  });

  const TRAPS = ["get", "has", "ownKeys", "getOwnPropertyDescriptor", "getPrototypeOf"] as const;
  type Trap = (typeof TRAPS)[number];
  /** The same object, with a Proxy trap that throws. */
  const trapped = <T extends object>(target: T, trap: Trap): T =>
    new Proxy(target, { [trap]: boom });
  /** A schema with the trap in that place of option `a`. */
  const TRAP_PLACES: Readonly<Record<string, (trap: Trap) => unknown>> = {
    root: (trap) => trapped(z.strictObject({ a: z.string().default("") }), trap),
    option: (trap) => z.strictObject({ a: trapped(z.string().default(""), trap) }),
    // A node does not let its `_zod` be changed: a plain object carries it, which the reading
    // treats the same.
    internals: (trap) => {
      const a = z.string().default("");
      return z.strictObject({ a: { _zod: trapped(a._zod, trap) } });
    },
    def: (trap) => {
      const { def, constr, traits } = z.string().default("")._zod;
      return z.strictObject({ a: { _zod: { def: trapped(def, trap), constr, traits } } });
    },
    check: (trap) => {
      const text = z.string().max(5);
      const first = text._zod.def.checks?.[0];
      if (!first) throw new Error("max has a check");
      Object.defineProperty(text._zod.def, "checks", {
        value: [trapped(first, trap)],
        enumerable: true,
      });
      return z.strictObject({ a: text.default("") });
    },
    shape: (trap) => z.strictObject(trapped({ a: z.string().default("") }, trap)),
    meta: (trap) => {
      const a = z.string().default("");
      z.globalRegistry.add(a, trapped({ title: "a" }, trap));
      return z.strictObject({ a });
    },
  };

  it("una trampa de Proxy que lanza, en cualquier lugar del esquema, no hace lanzar a la revisión", () => {
    // Each trap in each place: either it does not get used and the schema passes, or it is a
    // problem of the options with its path. The table says which; none throws.
    const seen: Record<string, string> = {};
    for (const [place, make] of Object.entries(TRAP_PLACES)) {
      for (const trap of TRAPS) {
        let options: unknown;
        try {
          options = make(trap);
        } catch {
          // Zod itself stumbles on the trap on building the schema: the author does not get to have
          // it.
          seen[`${place} ${trap}`] = "(no se arma)";
          continue;
        }
        const problems = optionProblemsOf(options);
        seen[`${place} ${trap}`] = problems
          .map((p) => `${p.path} ${p.reason} ${String(p.params.detail ?? "")}`.trim())
          .join("; ");
      }
    }
    // Those the reading does get to use. The rest (35 in total) pass: the trap is not touched.
    const root = "/versions/1/options options_not_plain cannot_freeze";
    const option = "/versions/1/options/a options_not_plain cannot_freeze";
    const expected: Record<string, string> = Object.fromEntries(
      Object.keys(TRAP_PLACES).flatMap((place) => TRAPS.map((trap) => [`${place} ${trap}`, ""])),
    );
    for (const key of ["root get", "root has"]) expected[key] = root;
    for (const key of ["shape get", "shape getOwnPropertyDescriptor", "shape ownKeys"]) {
      expected[key] = root;
    }
    for (const key of [
      "option get",
      "option has",
      "internals get",
      "internals has",
      "def get",
      "def getPrototypeOf",
      "def ownKeys",
      "check get",
      "check has",
      "meta get",
      "meta getOwnPropertyDescriptor",
      "meta ownKeys",
    ]) {
      expected[key] = option;
    }
    expected["meta has"] = "(no se arma)";
    expect(seen).toEqual(expected);
  });

  it("un getter del autor que lanza al leer un nodo es un problema con su camino", () => {
    const text = z.string();
    Object.defineProperty(text._zod.def, "type", { get: boom, enumerable: true });
    expect(optionProblemsOf(z.strictObject({ a: text.default("") }))).toEqual([
      notPlainAt("/a", "cannot_freeze"),
    ]);
    const described = z.string().default("");
    z.globalRegistry.add(described, {
      get title(): string {
        return boom();
      },
    });
    expect(optionProblemsOf(z.strictObject({ a: described }))).toEqual([
      notPlainAt("/a", "cannot_freeze"),
    ]);
    const internals = { def: { type: "object", shape: {}, catchall: z.never() } };
    Object.defineProperty(internals, "traits", { get: boom });
    expect(optionProblemsOf({ _zod: internals })).toEqual([notPlainAt("", "cannot_freeze")]);
  });

  it("un esquema de 20.000 niveles acaba la pila al leerlo: es un problema, no una caída", () => {
    // It only covers the reading. Without a depth cap, between some 1,500 and 3,000 levels the
    // result depends on the stack, and `register` can still throw `RangeError` at a later step
    // (measured with 2,400): it stays open in ADR 0157, «Third review».
    let deep: z.ZodType = z.string();
    for (let n = 0; n < 20_000; n += 1) deep = deep.optional();
    expect(optionProblemsOf(z.strictObject({ a: deep.default("") }))).toEqual([
      notPlainAt("/a", "cannot_freeze"),
    ]);
  });

  it("lo que la lista no puede ver en la definición de un nodo no pasa", () => {
    // Zod reads `coerce` even if it is not enumerated or arrives through the prototype, and
    // inherited checks: before they passed, and the registry validated something other than the
    // author's schema.
    const hidden = z.boolean();
    Object.defineProperty(hidden._zod.def, "coerce", { value: true, enumerable: false });
    expect(optionProblemsOf(z.strictObject({ a: hidden.default(false) }))).toEqual([
      notPlainAt("/a", "coerce"),
    ]);
    const inherited = new z.ZodBoolean(
      Object.assign(Object.create({ coerce: true }), { type: "boolean" }),
    );
    expect(optionProblemsOf(z.strictObject({ a: inherited.default(false) }))).toEqual([
      notPlainAt("/a", "cannot_copy"),
    ]);
    const marked = z.string();
    Object.defineProperty(marked._zod.def, Symbol("extra"), { value: boom, enumerable: true });
    expect(optionProblemsOf(z.strictObject({ a: marked.default("") }))).toEqual([
      notPlainAt("/a", "field", { field: "Symbol(extra)" }),
    ]);
  });

  it("una opción llamada __proto__ no desaparece de las reglas: pide su etiqueta", () => {
    // Before, it changed the prototype of the rules and was lost: the definition passed without it.
    const options = z.strictObject({ ["__proto__"]: z.string().default("") });
    const definition = patchVersion(kpiCard, 1, { options, optionLabels: {}, valueLabels: {} });
    expect(checkWidgetDefinition(definition)).toEqual([
      { path: "/versions/1/optionLabels/__proto__", reason: "missing_label", params: {} },
    ]);
  });

  it("un objeto estricto con kind y sin la otra clave no es una forma reservada", () => {
    // Minor 2 of the second review: without `field`, the strict object does not accept
    // `{ kind, field }`.
    const options = z.strictObject({
      sort: z
        .strictObject({ kind: z.enum(["field", "manual"]) })
        .nullable()
        .default(null),
    });
    expect(checkWidgetDefinition(patchVersion(kpiCard, 1, { options }))).toEqual([]);
  });

  it("un objeto con kind y field y otra clave obligatoria no es una forma reservada", () => {
    // The page reads as a reference `{ kind, field }` only: with a mandatory `order`, it is not
    // one.
    const options = z.strictObject({
      sort: z
        .strictObject({
          kind: z.enum(["field", "manual"]),
          field: z.string(),
          order: z.enum(["asc", "desc"]),
        })
        .nullable()
        .default(null),
    });
    expect(checkWidgetDefinition(patchVersion(kpiCard, 1, { options }))).toEqual([]);
  });

  it.each([
    ["las listas con etiquetas", (many: Record<string, Record<string, never>>) => many, ""],
    [
      "los valores de una lista",
      (many: Record<string, Record<string, never>>) => ({ format: many }),
      "/format",
    ],
  ] as const)("valueLabels tiene tope: %s", (_what, place, at) => {
    const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`v${i}`, {}]));
    const valueLabels = place(many) as WidgetVersion["valueLabels"];
    expect(checkWidgetDefinition(patchVersion(kpiCard, 1, { valueLabels }))).toContainEqual({
      path: `/versions/1/valueLabels${at}`,
      reason: "too_many",
      params: { maximum: 500 },
    });
  });

  it("admits a type that looks before the period chosen, by one period at least (ADR 0457)", () => {
    const data = kpiCard.versions[1]?.data;
    if (!data) throw new Error("kpi-card has data");
    const looking = (before: number) =>
      checkWidgetDefinition(patchVersion(kpiCard, 1, { data: { ...data, before } }));
    expect(looking(24)).toEqual([]);
    expect(looking(0).map(({ path }) => path)).toEqual(["/versions/1/data/before"]);
  });

  it("la copia congelada que falta viene en el problema, lista para escribir", async () => {
    const [found] = await checkWidgetContract(kpiCard, harnessFor(kpiCard, { frozen: {} }));
    expect(JSON.parse(String(found?.params.expected))).toEqual(mockHarness(kpiCard).frozen[1]);
  });

  it("revisar una definición no llama a la carga ni a las conversiones", () => {
    let calls = 0;
    const definition: WidgetDefinition = {
      ...bar,
      upgrades: {
        1: (p) => {
          calls += 1;
          return p;
        },
      },
      load: () => {
        calls += 1;
        return Promise.resolve("x");
      },
    };
    expect(checkWidgetDefinition(definition)).toEqual([]);
    expect(calls).toBe(0);
  });

  it("una definición que no es un objeto", () => {
    expect(checkWidgetDefinition(null)).toEqual([
      { path: "", reason: "not_an_object", params: {} },
    ]);
  });
});

/**
 * The indicator row (ADR 0173): several values side by side, each with its change against another
 * measure of the same result.
 */
import type {
  DataDeclaration,
  LocalizedText,
  SlotDeclaration,
  WidgetDefinition,
  WidgetPanel,
  WidgetVersion,
} from "@mixto/widgets";
import { ABBREVIATE, ACCENTS, FORMATS, GOOD_WHEN, MAX_DECIMALS } from "@mixto/widgets-kit/choices";
import {
  CHANGE_OPTION_LABELS,
  CHANGE_OPTIONS,
  VALUE_OPTION_LABELS,
  VALUE_OPTIONS,
} from "@mixto/widgets-kit/comparison-schema";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { GLYPH, GLYPH_VALUE_LABELS } from "@mixto/widgets-kit/names-schema";
import { z } from "zod";
import { load } from "./client";
import { LOOKS, MAX_INDICATORS, MAX_INDICATORS_BEFORE, MAX_LABEL_LENGTH } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const NUMERIC = ["integer", "decimal", "float"] as const;
const measures = (label: LocalizedText, min: number): SlotDeclaration => ({
  label,
  min,
  max: MAX_INDICATORS_BEFORE,
  roles: ["measure"],
  types: NUMERIC,
});

const INDICATOR = z.strictObject({
  label: z.string().max(MAX_LABEL_LENGTH).default(""),
  goodWhen: z.enum(GOOD_WHEN).default("up"),
  format: z.enum(FORMATS).default("auto"),
  decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
});
const indicatorsOf = <T extends z.ZodType>(indicator: T) =>
  z.array(indicator).max(MAX_INDICATORS_BEFORE).default([]);

const OPTIONS = z.strictObject({
  indicators: indicatorsOf(INDICATOR),
  abbreviate: z.enum(ABBREVIATE).default("auto"),
  showChange: z.boolean().default(true),
  dividers: z.boolean().default(true),
});
const OPTIONS_V3 = OPTIONS.extend({
  // Since 3 each indicator has a mini trend, and its color.
  indicators: indicatorsOf(INDICATOR.extend({ accent: z.enum(ACCENTS).default("chart1") })),
  showTrend: z.boolean().default(true),
  ...CHANGE_OPTIONS,
  ...VALUE_OPTIONS,
});

const DATA = {
  required: true,
  // Period comparison is task 7: here it is compared against other measures.
  compare: false,
  slots: {
    values: {
      ...measures(t("Valores, uno por indicador", "Values, one per indicator"), 1),
      alongside: { slots: ["against"], options: ["indicators"] },
    },
    against: measures(
      t(
        "Medidas de comparación, en el mismo orden que los valores",
        "Comparison measures, in the same order as the values",
      ),
      0,
    ),
  },
  extra: {},
} satisfies DataDeclaration;

/** Version 1: without events. Its frozen copy does not change. */
const v1: WidgetVersion = {
  size: {
    // A grid row measures 100 px in the factory theme, and the height of a cell is a minimum
    // (0166): the cell grows to its content, which depends on how many indicators it brings and on
    // how many lines they break into. With one row of height no gap is left below.
    phone: { min: { w: 12, h: 1 }, recommended: { w: 12, h: 1 } },
    tablet: { min: { w: 6, h: 1 }, recommended: { w: 12, h: 1 } },
    desktop: { min: { w: 6, h: 1 }, recommended: { w: 12, h: 1 } },
  },
  data: DATA,
  events: {},
  areas: null,
  options: OPTIONS,
  optionLabels: {
    indicators: t(
      "Ajustes de cada indicador, en el orden de los valores",
      "Settings for each indicator, in the order of the values",
    ),
    "indicators.*.label": t("Nombre (vacío: el de la columna)", "Name (empty: the column's)"),
    "indicators.*.goodWhen": t("Qué variación es buena", "Which change is good"),
    "indicators.*.format": t("Formato del valor", "Value format"),
    "indicators.*.decimals": t(
      "Decimales (vacío: los de la columna)",
      "Decimals (empty: the column's)",
    ),
    abbreviate: t("Abreviar los valores", "Abbreviate the values"),
    showChange: t("Mostrar la variación", "Show the change"),
    dividers: t("Línea entre indicadores", "Line between indicators"),
  },
  valueLabels: {
    "indicators.*.goodWhen": {
      up: t("Que suba", "Going up"),
      down: t("Que baje", "Going down"),
      neither: t("Ninguna", "Neither"),
    },
    "indicators.*.format": {
      auto: t("El de la columna", "The column's"),
      number: t("Número", "Number"),
      percent: t("Porcentaje", "Percent"),
      currency: t("Moneda", "Currency"),
    },
    abbreviate: {
      auto: t("Desde un millón", "From one million"),
      always: t("Siempre", "Always"),
      never: t("Nunca", "Never"),
    },
  },
};

/**
 * Version 3: each indicator can say how much it changed against another period and how it is coming
 * along.
 */
const v3: WidgetVersion = {
  ...v1,
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  data: {
    required: true,
    compare: true,
    slots: DATA.slots,
    extra: {
      trend: {
        label: t("Minitendencia", "Sparkline"),
        required: false,
        compare: false,
        slots: {
          axis: {
            label: t("Eje de fechas", "Date axis"),
            min: 1,
            max: 1,
            roles: ["dimension"],
            types: ["date", "datetime"],
          },
          values: measures(
            t("Valores, en el mismo orden que los indicadores", "Values, in the indicators' order"),
            1,
          ),
        },
      },
    },
  },
  options: OPTIONS_V3,
  optionLabels: {
    ...v1.optionLabels,
    showTrend: t("Mostrar la minitendencia", "Show the sparkline"),
    ...CHANGE_OPTION_LABELS,
    ...VALUE_OPTION_LABELS,
    "indicators.*.accent": t("Color de la minitendencia", "Sparkline color"),
  },
  valueLabels: {
    ...v1.valueLabels,
    "indicators.*.accent": {
      chart1: t("Color 1 del tema", "Theme color 1"),
      chart2: t("Color 2 del tema", "Theme color 2"),
      chart3: t("Color 3 del tema", "Theme color 3"),
      chart4: t("Color 4 del tema", "Theme color 4"),
      chart5: t("Color 5 del tema", "Theme color 5"),
      chart6: t("Color 6 del tema", "Theme color 6"),
    },
  },
  askOnAdd: {
    compare: ["indicators.*.goodWhen", "judgeOpenPeriod", "showComparedValue", "showPeriods"],
    trend: ["indicators.*.accent"],
  },
};

/**
 * Version 4 (ADR 0296): the first indicator may lead the row, larger, and each value may have a
 * goal, shown as a bar with how far it got.
 */
const v4: WidgetVersion = {
  ...v3,
  data: {
    required: true,
    compare: true,
    slots: {
      ...DATA.slots,
      values: {
        ...DATA.slots.values,
        alongside: { slots: ["against", "goal"], options: ["indicators"] },
      },
      goal: {
        ...measures(
          t("Metas, en el mismo orden que los valores", "Goals, in the same order as the values"),
          0,
        ),
        goalOf: { slot: "values" },
      },
    },
    extra: v3.data?.extra ?? {},
  },
  options: OPTIONS_V3.extend({ highlightFirst: z.boolean().default(true) }),
  optionLabels: {
    ...v3.optionLabels,
    highlightFirst: t("Destacar el primer indicador", "Highlight the first indicator"),
  },
};

const one = (label: LocalizedText, types: SlotDeclaration["types"]): SlotDeclaration => ({
  label,
  min: 1,
  max: 1,
  roles: ["dimension"],
  types,
});
const single = (label: LocalizedText): SlotDeclaration => ({ ...measures(label, 1), max: 1 });
const REACHED = {
  value: single(t("Valor", "Value")),
  goal: { ...single(t("Meta", "Goal")), goalOf: { slot: "value" } },
};
const COUNT = z
  .strictObject({ label: z.string().max(MAX_LABEL_LENGTH).default(""), icon: GLYPH })
  .default({ label: "", icon: null });
const LABEL_TEXT = t("Nombre", "Name");
const ICON_TEXT = t("Ícono (vacío: ninguno)", "Icon (empty: none)");

/** An indicator of the strip, in a row of up to so many. */
const indicatorUpTo = (most: number) =>
  INDICATOR.extend({
    accent: z.enum(ACCENTS).default("chart1"),
    icon: GLYPH,
    gap: z
      .number()
      .int()
      .min(0)
      .max(most - 1)
      .nullable()
      .default(null),
    gapDecimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
  });

const OPTIONS_V5 = OPTIONS_V3.extend({
  highlightFirst: z.boolean().default(true),
  look: z.enum(LOOKS).default("row"),
  indicators: indicatorsOf(indicatorUpTo(MAX_INDICATORS_BEFORE)),
  members: COUNT,
  steps: COUNT,
});

/**
 * Version 5 (ADR 0311): the row may be a compact strip, and count how many things and how many
 * moments reached their goal.
 */
const v5: WidgetVersion = {
  ...v4,
  data: {
    required: true,
    compare: true,
    slots: {
      ...v4.data?.slots,
      gap: {
        ...measures(
          t("Cuánto sobra o falta para la meta", "How much is over or short of the goal"),
          0,
        ),
        alongside: { places: ["indicators.*.gap"] },
      },
    },
    extra: {
      ...v3.data?.extra,
      members: {
        label: t("Cuántos llegan a su meta", "How many reach their goal"),
        required: false,
        compare: false,
        slots: { name: one(t("Quién", "Who"), ["text"]), ...REACHED },
      },
      steps: {
        label: t("Cuántas veces se llegó a la meta", "How many times the goal was reached"),
        required: false,
        compare: false,
        slots: { axis: one(t("Eje de fechas", "Date axis"), ["date", "datetime"]), ...REACHED },
      },
    },
  },
  options: OPTIONS_V5,
  optionLabels: {
    ...v4.optionLabels,
    look: t("Cómo se ve la fila", "How the row looks"),
    "indicators.*.icon": ICON_TEXT,
    "indicators.*.gap": t(
      "Cuánto sobra o falta (su lugar en la ranura; vacío: no se dice)",
      "How much is over or short (its place in the slot; empty: not said)",
    ),
    "indicators.*.gapDecimals": t(
      "Decimales de lo que sobra o falta (vacío: los de la columna)",
      "Decimals of how much is over or short (empty: the column's)",
    ),
    members: t("Cuántos llegan a su meta", "How many reach their goal"),
    "members.label": LABEL_TEXT,
    "members.icon": ICON_TEXT,
    steps: t("Cuántas veces se llegó a la meta", "How many times the goal was reached"),
    "steps.label": LABEL_TEXT,
    "steps.icon": ICON_TEXT,
  },
  valueLabels: {
    ...v4.valueLabels,
    look: {
      row: t("Cifras grandes", "Large figures"),
      strip: t("Franja compacta", "Compact strip"),
    },
    "indicators.*.icon": GLYPH_VALUE_LABELS,
    "members.icon": GLYPH_VALUE_LABELS,
    "steps.icon": GLYPH_VALUE_LABELS,
  },
};

const OPTIONS_V6 = OPTIONS_V5.extend({ smooth: z.boolean().default(true) });

const PANEL_V6: WidgetPanel = {
  sections: [
    {
      label: t("Apariencia", "Appearance"),
      options: ["look", "highlightFirst", "dividers", "abbreviate", "showChange"],
    },
    { label: t("Minitendencias", "Sparklines"), options: ["showTrend", "smooth"] },
  ],
  code: ["indicators", "members", "steps"],
  byField: { indicators: "values" },
  labels: {
    showChange: t("Variación", "Change"),
    showTrend: t("Mostrarlas", "Show them"),
    smooth: t("Líneas curvas entre los puntos", "Lines that curve between their points"),
    indicators: t("ajustes de cada indicador", "settings of each indicator"),
    members: t("cuántos llegan a su meta", "how many reach their goal"),
    steps: t("cuántas veces se llegó a la meta", "how many times the goal was reached"),
  },
  when: {
    // A strip is compact: its cells are the same size and draw no trend.
    highlightFirst: { option: "look", is: "row" },
    dividers: { option: "look", is: "row" },
    showTrend: { option: "look", is: "row" },
    smooth: [
      { option: "look", is: "row" },
      { option: "showTrend", is: true },
    ],
  },
};

/** Version 6 (ADR 0339): the sparklines curve between their points, or not. */
const v6: WidgetVersion = {
  ...v5,
  options: OPTIONS_V6,
  optionLabels: { ...v5.optionLabels, smooth: t("Minitendencias curvas", "Curved sparklines") },
  askOnAdd: { ...v5.askOnAdd, trend: ["indicators.*.accent", "smooth"] },
  panel: PANEL_V6,
};

/** The same slots, with place for as many as a row takes since version 7. */
const wider = (slots: Readonly<Record<string, SlotDeclaration>>) =>
  Object.fromEntries(
    Object.entries(slots).map(([name, slot]) => [
      name,
      slot.max === MAX_INDICATORS_BEFORE ? { ...slot, max: MAX_INDICATORS } : slot,
    ]),
  );

/**
 * Version 7 (ADR 0422): up to twelve indicators, and a row is born as a strip, where each figure
 * carries its change beside it and how it is coming along.
 */
const v7: WidgetVersion = {
  ...v6,
  startsCompared: true,
  // A strip also goes in a narrow column, one figure under the other.
  size: {
    phone: { min: { w: 6, h: 1 }, recommended: { w: 12, h: 1 } },
    tablet: { min: { w: 3, h: 1 }, recommended: { w: 12, h: 1 } },
    desktop: { min: { w: 2, h: 1 }, recommended: { w: 12, h: 1 } },
  },
  data: v6.data && {
    ...v6.data,
    slots: {
      ...wider(v6.data.slots),
      gap: {
        ...(wider(v6.data.slots).gap as SlotDeclaration),
        // Which one is of each figure is chosen in its settings.
        alongside: { places: ["indicators.*.gap"] },
      },
    },
    extra: Object.fromEntries(
      Object.entries(v6.data.extra).map(([name, shape]) => [
        name,
        { ...shape, slots: wider(shape.slots) },
      ]),
    ),
  },
  options: OPTIONS_V6.extend({
    look: z.enum(LOOKS).default("strip"),
    indicators: z.array(indicatorUpTo(MAX_INDICATORS)).max(MAX_INDICATORS).default([]),
  }),
  panel: {
    ...PANEL_V6,
    // One by one: what each figure is called, its icon, how it is written and which change is good.
    series: {
      slot: "values",
      name: t("Cifras, en su orden", "Figures, in their order"),
      add: t("Agregar cifra", "Add a figure"),
      remove: t("Quitar cifra", "Remove the figure"),
      options: ["indicators"],
      paired: ["against", "goal"],
    },
    code: ["members", "steps"],
    labels: {
      ...PANEL_V6.labels,
      "indicators.*.label": t("Nombre", "Name"),
      "indicators.*.icon": t("Ícono", "Icon"),
      "indicators.*.format": t("Formato", "Format"),
      "indicators.*.decimals": t("Decimales", "Decimals"),
      "indicators.*.goodWhen": t("Qué variación es buena", "Which change is good"),
      "indicators.*.accent": t("Color de su minitendencia", "Color of its sparkline"),
      "indicators.*.gap": t("Cuánto sobra o falta", "How much is over or short"),
      "indicators.*.gapDecimals": t("Decimales de lo que sobra o falta", "Decimals of that amount"),
    },
    empty: {
      "indicators.*.icon": t("Sin ícono", "No icon"),
      "indicators.*.gap": t("No se dice", "It is not said"),
    },
    when: {
      highlightFirst: { option: "look", is: "row" },
      dividers: { option: "look", is: "row" },
      smooth: { option: "showTrend", is: true },
      "indicators.*.goodWhen": { option: "showChange", is: true },
      "indicators.*.accent": { option: "showTrend", is: true },
      "indicators.*.gap": { option: "look", is: "strip" },
      "indicators.*.gapDecimals": [
        { option: "look", is: "strip" },
        { option: "indicators.*.gap", is: null, not: true },
      ],
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "kpi-row",
    version: 7,
    name: t("Fila de indicadores", "Indicator row"),
    description: t(
      "Varios valores lado a lado, cada uno con su variación frente a otra medida.",
      "Several values side by side, each with its change against another measure.",
    ),
    icon: "layout-panel-top",
    category: "indicators",
    exports: [],
  },
  versions: {
    1: v1,
    // Version 2 (ADR 0195) only adds the `select` event: the tap on an indicator.
    2: { ...v1, events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION } },
    // Version 3 (ADR 0264) admits comparing with another period and the mini trend of each value.
    3: v3,
    4: v4,
    5: v5,
    6: v6,
    7: v7,
  },
  // Nothing of an earlier version stops being valid: the conversion leaves the widget as it was. A
  // row made before version 4 keeps all its indicators the same size.
  upgrades: {
    1: (previous) => previous,
    2: (previous) => previous,
    3: (previous) => ({
      ...previous,
      options: { highlightFirst: false, ...previous.options },
    }),
    4: (previous) => previous,
    // One made before keeps its straight sparklines.
    5: (previous) => ({ ...previous, options: { smooth: false, ...previous.options } }),
    // One made before without choosing how it looks keeps its large figures.
    6: (previous) => ({ ...previous, options: { look: "row", ...previous.options } }),
  },
  load,
};

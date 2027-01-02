/**
 * The indicator card (ADR 0173): a value, its change against another measure of the same result,
 * its goal and a sparkline.
 */
import type {
  DataDeclaration,
  LocalizedText,
  SlotDeclaration,
  WidgetDefinition,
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
import { z } from "zod";
import { load } from "./client";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const NUMERIC = ["integer", "decimal", "float"] as const;
const measure = (label: LocalizedText, min: number): SlotDeclaration => ({
  label,
  min,
  max: 1,
  roles: ["measure"],
  types: NUMERIC,
});

const DATA: DataDeclaration = {
  required: true,
  // Period comparison is task 7: here it is compared against another measure.
  compare: false,
  slots: {
    value: measure(t("Valor", "Value"), 1),
    against: measure(t("Medida de comparación", "Comparison measure"), 0),
    goal: { ...measure(t("Meta", "Goal"), 0), goalOf: { slot: "value" } },
  },
  extra: {
    trend: {
      label: t("Minigráfico", "Sparkline"),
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
        values: measure(t("Valores", "Values"), 1),
      },
    },
  },
};

const OPTIONS = z.strictObject({
  format: z.enum(FORMATS).default("auto"),
  decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
  abbreviate: z.enum(ABBREVIATE).default("auto"),
  goodWhen: z.enum(GOOD_WHEN).default("up"),
  showChange: z.boolean().default(true),
  showGoal: z.boolean().default(true),
  showTrend: z.boolean().default(true),
  accent: z.enum(ACCENTS).default("chart1"),
});

/** Version 1: without events. Its frozen copy does not change. */
const v1: WidgetVersion = {
  size: {
    // A grid row measures 100 px in the factory theme: two fit the whole card.
    phone: { min: { w: 6, h: 2 }, recommended: { w: 6, h: 2 } },
    tablet: { min: { w: 4, h: 2 }, recommended: { w: 4, h: 2 } },
    desktop: { min: { w: 3, h: 2 }, recommended: { w: 3, h: 2 } },
  },
  data: DATA,
  events: {},
  areas: null,
  options: OPTIONS,
  optionLabels: {
    format: t("Formato del valor", "Value format"),
    decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
    abbreviate: t("Abreviar el valor", "Abbreviate the value"),
    goodWhen: t("Qué variación es buena", "Which change is good"),
    showChange: t("Mostrar la variación", "Show the change"),
    showGoal: t("Mostrar la meta", "Show the goal"),
    showTrend: t("Mostrar el minigráfico", "Show the sparkline"),
    accent: t("Color de acento", "Accent color"),
  },
  valueLabels: {
    format: {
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
    goodWhen: {
      up: t("Que suba", "Going up"),
      down: t("Que baje", "Going down"),
      neither: t("Ninguna", "Neither"),
    },
    accent: {
      chart1: t("Color 1 del tema", "Theme color 1"),
      chart2: t("Color 2 del tema", "Theme color 2"),
      chart3: t("Color 3 del tema", "Theme color 3"),
      chart4: t("Color 4 del tema", "Theme color 4"),
      chart5: t("Color 5 del tema", "Theme color 5"),
      chart6: t("Color 6 del tema", "Theme color 6"),
    },
  },
};

const OPTIONS_V3 = OPTIONS.extend({ ...CHANGE_OPTIONS, ...VALUE_OPTIONS });

/**
 * Version 3 (ADR 0264) compares with another period and lets one choose what is said about that
 * comparison.
 */
const v3: WidgetVersion = {
  ...v1,
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  data: { ...DATA, compare: true },
  options: OPTIONS_V3,
  optionLabels: { ...v1.optionLabels, ...CHANGE_OPTION_LABELS, ...VALUE_OPTION_LABELS },
  askOnAdd: {
    compare: ["goodWhen", "judgeOpenPeriod", "showComparedValue", "showPeriods"],
    trend: ["accent"],
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "kpi-card",
    version: 4,
    name: t("Tarjeta de indicador", "Indicator card"),
    description: t(
      "Un valor con su variación frente a otra medida, su meta y su minigráfico.",
      "A value with its change against another measure, its goal and a sparkline.",
    ),
    icon: "gauge",
    category: "indicators",
    exports: [],
  },
  versions: {
    1: v1,
    // Version 2 (ADR 0195) only adds the `select` event: the tap on an indicator.
    2: { ...v1, events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION } },
    3: v3,
    // Version 4 (ADR 0339): the sparkline curves between its points, or not.
    4: {
      ...v3,
      starts: { question: "figure" },
      startsCompared: true,
      options: OPTIONS_V3.extend({ smooth: z.boolean().default(true) }),
      optionLabels: { ...v3.optionLabels, smooth: t("Minigráfico curvo", "Curved sparkline") },
      askOnAdd: { ...v3.askOnAdd, trend: ["accent", "smooth"] },
      panel: {
        sections: [
          { label: t("Números", "Numbers"), options: ["format", "decimals", "abbreviate"] },
          { label: t("Qué se ve", "What is seen"), options: ["showChange", "showGoal"] },
          {
            label: t("Minigráfico", "Sparkline"),
            options: ["showTrend", "smooth", "accent"],
          },
        ],
        labels: {
          format: t("Formato", "Format"),
          decimals: t("Decimales", "Decimals"),
          abbreviate: t("Abreviar", "Abbreviate"),
          showChange: t("Variación", "Change"),
          showGoal: t("Meta", "Goal"),
          showTrend: t("Mostrarlo", "Show it"),
          smooth: t("Línea curva entre los puntos", "Line that curves between its points"),
          accent: t("Color", "Color"),
        },
        when: {
          smooth: { option: "showTrend", is: true },
          accent: { option: "showTrend", is: true },
        },
      },
    },
  },
  // Nothing of an earlier version stops being valid: the conversion leaves the widget as it was. One
  // made before version 4 keeps its straight sparkline.
  upgrades: {
    1: (previous) => previous,
    2: (previous) => previous,
    3: (previous) => ({ ...previous, options: { smooth: false, ...previous.options } }),
  },
  load,
};

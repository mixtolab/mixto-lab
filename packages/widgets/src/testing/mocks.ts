/**
 * Tipos de widget de mentira, para la suite de contrato y para validar los ejemplos de página
 * de `packages/core/fixtures/page/` (ADR 0157). No dibujan nada: su componente es un texto. Sus
 * nombres son los de los ejemplos; los widgets de verdad llegan con las tareas 12 a 18.
 */
import { PAGE_NAME_PATTERN } from "@mixto/core";
import { z } from "zod";
import {
  type DataDeclaration,
  type EventDeclaration,
  freezeOptions,
  type LocalizedText,
  optionFieldRef,
  optionPaths,
  optionValues,
  type SizeDeclaration,
  type SlotDeclaration,
  type WidgetDefinition,
  type WidgetManifest,
  type WidgetVersion,
} from "../manifest";

const t = (es: string, en: string): LocalizedText => ({ es, en });

/** Una etiqueta por opción, sacada del esquema. Sirve para los de mentira; uno real las escribe. */
export function labelsFor(schema: z.ZodType): Record<string, LocalizedText> {
  return Object.fromEntries(optionPaths(freezeOptions(schema)).map((p) => [p, t(p, p)]));
}

/** Una etiqueta por cada valor de una lista cerrada, sacada del esquema. Como `labelsFor`. */
export function valueLabelsFor(schema: z.ZodType): Record<string, Record<string, LocalizedText>> {
  return Object.fromEntries(
    Object.entries(optionValues(freezeOptions(schema))).map(([path, values]) => [
      path,
      Object.fromEntries(values.map((v) => [v, t(v, v)])),
    ]),
  );
}

/** El esquema de opciones con sus dos juegos de etiquetas, para armar o cambiar una versión. */
export function labelled<S extends z.ZodType>(options: S) {
  return { options, optionLabels: labelsFor(options), valueLabels: valueLabelsFor(options) };
}

const NUMERIC = ["integer", "decimal", "float"] as const;
const ANY = ["text", "integer", "decimal", "float", "boolean", "date", "datetime", "time"] as const;

const slot = (
  min: number,
  max: number,
  roles: SlotDeclaration["roles"],
  types: SlotDeclaration["types"],
): SlotDeclaration => ({ label: t("Ranura", "Slot"), min, max, roles, types });

const size = (w: number, h: number): SizeDeclaration => ({
  phone: { min: { w: 6, h }, recommended: { w: 12, h } },
  tablet: { min: { w: Math.min(w, 6), h }, recommended: { w: 6, h } },
  desktop: { min: { w, h }, recommended: { w: Math.max(w, 4), h } },
});

const event = (point: boolean, value: EventDeclaration["value"] = []): EventDeclaration => ({
  label: t("Evento", "Event"),
  point,
  value,
});

const manifest = (
  type: string,
  version: number,
  category: WidgetManifest["category"],
  exports: WidgetManifest["exports"] = [],
): WidgetManifest => ({
  contract: 1,
  type,
  version,
  name: t(`Widget ${type}`, `Widget ${type}`),
  description: t("Un widget de mentira.", "A fake widget."),
  icon: "square",
  category,
  exports,
});

function version<S extends z.ZodType>(
  parts: Omit<WidgetVersion<S>, "optionLabels" | "valueLabels" | "size"> & {
    size?: SizeDeclaration;
  },
): WidgetVersion<S> {
  return { size: size(3, 2), ...parts, ...labelled(parts.options) };
}

const load = (type: string) => () => Promise.resolve(`component:${type}`);

const seriesData = (extra: DataDeclaration["extra"] = {}): DataDeclaration => ({
  required: true,
  compare: true,
  slots: {
    axis: slot(1, 1, ["dimension"], ["date", "datetime", "text", "integer"]),
    values: slot(1, 8, ["measure"], NUMERIC),
    series: slot(0, 1, ["dimension"], ["text"]),
  },
  extra,
});

export const kpiCard: WidgetDefinition = {
  manifest: manifest("kpi-card", 1, "indicators", ["image"]),
  versions: {
    1: version({
      data: {
        required: true,
        compare: true,
        slots: { value: slot(1, 1, ["measure"], NUMERIC) },
        extra: {
          trend: {
            label: t("Minigráfico", "Sparkline"),
            required: false,
            compare: false,
            slots: {
              axis: slot(1, 1, ["dimension"], ["date", "datetime"]),
              values: slot(1, 1, ["measure"], NUMERIC),
            },
          },
        },
      },
      events: { open: event(false) },
      areas: null,
      options: z.strictObject({
        format: z.enum(["number", "currency", "percent"]).default("number"),
        goal: z.number().nullable().default(null),
      }),
    }),
  },
  upgrades: {},
  load: load("kpi-card"),
};

export const table: WidgetDefinition = {
  manifest: manifest("table", 1, "tables", ["csv", "xlsx"]),
  versions: {
    1: version({
      size: size(4, 4),
      data: {
        required: true,
        compare: true,
        slots: {
          rows: slot(1, 10, ["dimension"], ANY),
          values: slot(0, 20, ["measure"], NUMERIC),
        },
        extra: {
          totals: {
            label: t("Totales", "Totals"),
            required: false,
            compare: false,
            slots: { values: slot(1, 20, ["measure"], NUMERIC) },
          },
        },
      },
      events: { select: event(true) },
      areas: null,
      options: z.strictObject({
        totals: z.boolean().default(false),
        pageSize: z.number().int().min(10).max(500).default(50),
        columns: z
          .array(z.strictObject({ field: optionFieldRef(), width: z.enum(["narrow", "wide"]) }))
          .max(50)
          .default([]),
      }),
    }),
  },
  upgrades: {},
  load: load("table"),
};

export const line: WidgetDefinition = {
  manifest: manifest("line", 1, "series", ["csv", "image"]),
  versions: {
    1: version({
      size: size(4, 3),
      data: seriesData(),
      events: { select: event(true) },
      areas: null,
      options: z.strictObject({}),
    }),
  },
  upgrades: {},
  load: load("line"),
};

const barTotals: DataDeclaration["extra"] = {
  totals: {
    label: t("Totales", "Totals"),
    required: false,
    compare: false,
    slots: { values: slot(1, 20, ["measure"], NUMERIC) },
  },
};
const orientation = z.enum(["vertical", "horizontal"]).default("vertical");

/** Dos versiones: la 2 suma barras apiladas, anotaciones y el evento `open`. */
export const bar: WidgetDefinition = {
  manifest: manifest("bar", 2, "series", ["csv", "image"]),
  versions: {
    1: version({
      size: size(4, 3),
      data: seriesData(barTotals),
      events: { select: event(true) },
      areas: null,
      options: z.strictObject({ orientation }),
    }),
    2: version({
      size: size(4, 3),
      data: seriesData(barTotals),
      events: { select: event(true), open: event(true) },
      areas: null,
      options: z.strictObject({
        orientation,
        stacked: z.boolean().default(false),
        annotations: z
          .array(
            z.strictObject({ at: z.string().min(1).max(200), label: z.string().min(1).max(200) }),
          )
          .max(50)
          .default([]),
      }),
    }),
  },
  // Lo de la 1 vale igual en la 2: lo nuevo tiene valor por defecto.
  upgrades: { 1: (previous) => ({ ...previous, options: { ...previous.options } }) },
  load: load("bar"),
};

export const select: WidgetDefinition = {
  manifest: manifest("select", 1, "controls"),
  versions: {
    1: version({
      size: size(2, 1),
      data: {
        required: false,
        compare: false,
        slots: {
          value: slot(1, 1, ["dimension"], ["text", "integer"]),
          label: slot(0, 1, ["dimension"], ["text"]),
        },
        extra: {},
      },
      events: { change: event(false, ["choice", "list"]), reset: event(false) },
      areas: null,
      options: z.strictObject({
        search: z.boolean().default(false),
        multiple: z.boolean().default(false),
      }),
    }),
  },
  upgrades: {},
  load: load("select"),
};

export const dateRangePicker: WidgetDefinition = {
  manifest: manifest("date-range-picker", 1, "controls"),
  versions: {
    1: version({
      size: size(2, 1),
      data: null,
      events: { change: event(false, ["date_range"]) },
      areas: null,
      options: z.strictObject({
        shortcuts: z
          .array(z.enum(["today", "last_7_days", "this_month", "last_month", "this_year"]))
          .max(20)
          .default([]),
      }),
    }),
  },
  upgrades: {},
  load: load("date-range-picker"),
};

/** Un contenedor: sus áreas salen de `options.tabs[].id`. */
export const tabs: WidgetDefinition = {
  manifest: manifest("tabs", 1, "structure"),
  versions: {
    1: version({
      size: size(6, 4),
      data: null,
      events: {},
      areas: { kind: "option", option: "tabs", key: "id" },
      options: z.strictObject({
        tabs: z
          .array(
            z.strictObject({
              id: z.string().regex(PAGE_NAME_PATTERN),
              label: z.string().min(1).max(200),
            }),
          )
          .min(1)
          .max(20),
        sticky: z.boolean().default(false),
      }),
    }),
  },
  upgrades: {},
  load: load("tabs"),
};

export const text: WidgetDefinition = {
  manifest: manifest("text", 1, "content"),
  versions: {
    1: version({
      size: size(2, 1),
      data: {
        required: false,
        compare: false,
        slots: { values: slot(0, 20, ["dimension", "measure"], ANY) },
        extra: {},
      },
      events: {},
      areas: null,
      options: z.strictObject({ text: z.string().min(1).max(20_000) }),
    }),
  },
  upgrades: {},
  load: load("text"),
};

const channel = z.strictObject({
  field: z.string().min(1).max(200).optional(),
  datum: z
    .strictObject({ kind: z.literal("value"), value: z.union([z.number(), z.string().max(200)]) })
    .optional(),
  axis: z
    .strictObject({
      format: z
        .strictObject({
          style: z.enum(["number", "currency", "percent"]),
          digits: z.number().int().min(0).max(6),
        })
        .optional(),
    })
    .optional(),
});

export const chartSpec: WidgetDefinition = {
  manifest: manifest("chart-spec", 1, "free", ["image"]),
  versions: {
    1: version({
      size: size(4, 3),
      data: {
        required: true,
        compare: false,
        slots: {
          x: slot(1, 1, ["dimension", "measure"], ANY),
          y: slot(1, 4, ["dimension", "measure"], ANY),
        },
        extra: {},
      },
      events: {},
      areas: null,
      options: z.strictObject({
        spec: z.strictObject({
          layers: z
            .array(
              z.strictObject({
                mark: z.strictObject({ type: z.enum(["line", "bar", "area", "point", "rule"]) }),
                encoding: z.strictObject({ x: channel.optional(), y: channel.optional() }),
              }),
            )
            .min(1)
            .max(10),
        }),
      }),
    }),
  },
  upgrades: {},
  load: load("chart-spec"),
};

/** Los nueve tipos de mentira: los cuatro del ejemplo de cinco widgets y los de `v1-all-parts`. */
export const MOCK_WIDGETS: readonly WidgetDefinition[] = [
  kpiCard,
  table,
  line,
  bar,
  select,
  dateRangePicker,
  tabs,
  text,
  chartSpec,
];

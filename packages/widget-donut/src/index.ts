/**
 * The donut (ADR 0193, and 0405 since version 2): how much each part of a whole is, and what moved
 * it since what it is compared with.
 */
import type { LocalizedText, WidgetDefinition, WidgetVersion } from "@mixto/widgets";
import { ABBREVIATE, FORMATS, MAX_DECIMALS } from "@mixto/widgets-kit/choices";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { MAX_PARTS, MIN_PARTS } from "@mixto/widgets-kit/parts/options";
import { INNER_ORDERS } from "@mixto/widgets-kit/parts/reading";
import {
  count,
  FACTS_SECTION,
  LIST_FIELDS,
  LIST_LABELS,
  LIST_PANEL,
  LIST_SECTION,
  LIST_VALUE_LABELS,
  LOOK_SECTIONS,
  PARTS_ASKS,
  PARTS_FIELDS,
  PARTS_LABELS,
  PARTS_PANEL,
  PARTS_SLOTS,
  PARTS_VALUE_LABELS,
  PARTS_WHOLES,
  WHOLE_SECTION,
  word,
} from "@mixto/widgets-kit/parts/schema";
import { z } from "zod";
import { load } from "./client";
import {
  DEFAULT_OPTIONS,
  LEGEND_VALUES,
  MAX_INNER,
  SAYS,
  SHAPES,
  SHAPES_BEFORE,
  SIZES,
  SLICES_BEFORE,
  STRENGTHS,
  THICKNESS,
  TOTAL_LABEL_MAX,
} from "./options";
import { fromVersion1 } from "./upgrade";

const t = (es: string, en: string): LocalizedText => ({ es, en });

const v1: WidgetVersion = {
  starts: { question: "share" },
  size: {
    // A grid row measures 100 px. On a phone the list goes below the drawing.
    phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 4 } },
    tablet: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 3 } },
    desktop: { min: { w: 3, h: 3 }, recommended: { w: 4, h: 3 } },
  },
  data: {
    required: true,
    compare: false,
    slots: {
      category: {
        label: t("Parte", "Part"),
        min: 1,
        max: 1,
        roles: ["dimension"],
        types: ["text", "integer", "boolean", "date", "datetime"],
        named: true,
      },
      value: {
        label: t("Valor", "Value"),
        min: 1,
        max: 1,
        roles: ["measure"],
        types: ["integer", "decimal", "float"],
      },
    },
    extra: {},
    // What goes in the middle, and what each part is a share of (ADR 0403).
    wholes: { whole: {} },
  },
  // The click on a part (ADR 0195 and 0205): it brings its row and, as value, the value field.
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  areas: null,
  options: z.strictObject({
    shape: z.enum(SHAPES_BEFORE).default("donut"),
    showTotal: z.boolean().default(true),
    totalLabel: z.string().max(TOTAL_LABEL_MAX).nullable().default(null),
    showLegend: z.boolean().default(true),
    legendValues: z.enum(LEGEND_VALUES).default("both"),
    maxSlices: z.number().int().min(MIN_PARTS).max(MAX_PARTS).default(SLICES_BEFORE),
    format: z.enum(FORMATS).default("auto"),
    decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
    abbreviate: z.enum(ABBREVIATE).default("auto"),
  }),
  optionLabels: {
    shape: t("Forma", "Shape"),
    showTotal: t("Mostrar el total en el centro", "Show the total in the middle"),
    totalLabel: t("Texto bajo el total (vacío: «Total»)", "Text under the total (empty: “Total”)"),
    showLegend: t("Mostrar la lista de partes", "Show the list of parts"),
    legendValues: t("Qué acompaña a cada parte", "What goes with each part"),
    maxSlices: t("Partes a la vista (el resto se junta)", "Parts shown (the rest are merged)"),
    format: t("Formato del valor", "Value format"),
    decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
    abbreviate: t("Abreviar el valor", "Abbreviate the value"),
  },
  valueLabels: {
    shape: { donut: t("Dona", "Donut"), pie: t("Entera", "Pie") },
    legendValues: {
      both: t("El valor y su parte del total", "The value and its share"),
      value: t("El valor", "The value"),
      share: t("Su parte del total", "Its share"),
      none: t("Solo el nombre", "Just the name"),
    },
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
  },
  // Configured on screen (ADR 0354).
  panel: {
    sections: [
      {
        label: t("Apariencia", "Appearance"),
        options: ["shape", "showTotal", "totalLabel", "showLegend", "legendValues", "maxSlices"],
      },
      { label: t("Números", "Numbers"), options: ["format", "decimals", "abbreviate"] },
    ],
    labels: {
      showTotal: t("Total en el centro", "Total in the middle"),
      totalLabel: t("Texto bajo el total", "Text under the total"),
      showLegend: t("Lista de partes", "List of parts"),
      format: t("Formato", "Format"),
      decimals: t("Decimales", "Decimals"),
      abbreviate: t("Abreviar el valor", "Abbreviate the value"),
    },
    // There is only a middle with a hole, and only a list says something beside each name.
    when: {
      showTotal: { option: "shape", is: "donut" },
      totalLabel: [
        { option: "shape", is: "donut" },
        { option: "showTotal", is: true },
      ],
      legendValues: { option: "showLegend", is: true },
    },
    empty: { totalLabel: t("Total, promedio…", "Total, average…") },
  },
};

const LISTED = { option: "showList", is: true } as const;
const WITHIN = { option: "showWithin", is: true } as const;
const HOLLOW = { option: "shape", is: ["auto", "donut", "half"] } as const;

/**
 * Version 2 (ADR 0405): its parts say what moved the whole, and its table says it with figures. It
 * can be as low as two rows of the grid, where half a hoop leaves room for its figure.
 */
const v2: WidgetVersion = {
  ...v1,
  size: {
    phone: { min: { w: 12, h: 2 }, recommended: { w: 12, h: 4 } },
    tablet: { min: { w: 4, h: 2 }, recommended: { w: 6, h: 3 } },
    desktop: { min: { w: 3, h: 2 }, recommended: { w: 5, h: 3 } },
  },
  data: {
    required: true,
    compare: true,
    slots: PARTS_SLOTS,
    extra: {},
    wholes: PARTS_WHOLES,
  },
  options: z.strictObject({
    shape: z.enum(SHAPES).default(DEFAULT_OPTIONS.shape),
    thickness: z.enum(THICKNESS).default(DEFAULT_OPTIONS.thickness),
    size: z.enum(SIZES).default(DEFAULT_OPTIONS.size),
    says: z.enum(SAYS).default(DEFAULT_OPTIONS.says),
    strength: z.enum(STRENGTHS).default(DEFAULT_OPTIONS.strength),
    showShares: z.boolean().default(DEFAULT_OPTIONS.showShares),
    showWithin: z.boolean().default(DEFAULT_OPTIONS.showWithin),
    withinName: word,
    withinOrder: z.enum(INNER_ORDERS).default(DEFAULT_OPTIONS.withinOrder),
    withinRows: count(1, MAX_INNER),
    ...PARTS_FIELDS,
    ...LIST_FIELDS,
  }),
  optionLabels: {
    shape: t("Forma", "Shape"),
    thickness: t("Grosor del anillo", "Thickness of the drawing"),
    size: t("Tamaño del dibujo", "Size of the drawing"),
    says: t("Qué dice la fuerza del color", "What the strength of the color says"),
    strength: t("Fuerza del color, si no dice nada", "Strength of the color, if it says nothing"),
    showShares: t("Escribir la parte de cada una en el dibujo", "Write each share in the drawing"),
    showWithin: t("Mostrar lo que hay dentro de cada parte", "Show what is inside each part"),
    withinName: t("Título de lo de adentro", "Title of what is inside"),
    withinOrder: t("Qué va primero de lo de adentro", "What goes first of what is inside"),
    withinRows: t("Cuántos se ven de lo de adentro", "How many of what is inside are seen"),
    ...PARTS_LABELS,
    ...LIST_LABELS,
  },
  valueLabels: {
    shape: {
      auto: t("La que cabe", "The one that fits"),
      donut: t("Anillo", "Donut"),
      half: t("Medio anillo", "Half a donut"),
      pie: t("Entera", "Pie"),
    },
    thickness: {
      thin: t("Fino", "Thin"),
      medium: t("Medio", "Medium"),
      thick: t("Grueso", "Thick"),
    },
    size: {
      auto: t("El que cabe", "The one that fits"),
      small: t("Más chico", "Smaller"),
      large: t("Más grande", "Larger"),
    },
    says: {
      change: t("Lo que cambió", "What changed"),
      half: t("Las que hacen la mitad", "The ones that make half"),
      none: t("Nada, solo las partes", "Nothing, only the parts"),
    },
    strength: { soft: t("Suave", "Soft"), full: t("Llena", "Full") },
    withinOrder: {
      change: t("Lo que más cambió", "What changed the most"),
      value: t("Lo mayor", "The largest"),
    },
    ...PARTS_VALUE_LABELS,
    ...LIST_VALUE_LABELS,
  },
  askOnAdd: PARTS_ASKS,
  panel: {
    ...PARTS_PANEL,
    sections: [
      {
        label: t("Forma", "Shape"),
        options: ["shape", "thickness", "size", "says", "strength", "showShares"],
      },
      WHOLE_SECTION,
      FACTS_SECTION,
      LIST_SECTION,
      {
        label: t("Dentro de cada parte", "Inside each part"),
        options: ["showWithin", "withinName", "withinOrder", "withinRows"],
      },
      ...LOOK_SECTIONS,
    ],
    ordered: ["facts", "columns"],
    add: { ...PARTS_PANEL.add, ...LIST_PANEL.add },
    empty: {
      ...PARTS_PANEL.empty,
      ...LIST_PANEL.empty,
      withinName: t("Automático", "Automatic"),
    },
    labels: {
      ...PARTS_PANEL.labels,
      ...LIST_PANEL.labels,
      thickness: t("Grosor", "Thickness"),
      size: t("Tamaño", "Size"),
      says: t("El color fuerte dice", "The strong color says"),
      strength: t("Color", "Color"),
      showShares: t("Parte de cada una en el dibujo", "Each share in the drawing"),
      showWithin: t("Mostrarlo", "Show it"),
      withinName: t("Título", "Title"),
      withinOrder: t("Primero va", "First goes"),
      withinRows: t("Cuántos", "How many"),
    },
    when: {
      ...PARTS_PANEL.when,
      ...LIST_PANEL.when,
      thickness: HOLLOW,
      size: LISTED,
      strength: { option: "says", is: "none" },
      showWithin: LISTED,
      withinName: [LISTED, WITHIN],
      withinOrder: [LISTED, WITHIN],
      withinRows: [LISTED, WITHIN],
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "donut",
    version: 2,
    name: t("Dona", "Donut"),
    description: t(
      "Cuánto es cada parte de un total, y cuál lo hizo subir o bajar.",
      "How much each part of a whole is, and which one made it go up or down.",
    ),
    icon: "chart-donut",
    category: "composition",
    exports: [],
  },
  versions: { 1: v1, 2: v2 },
  upgrades: {
    1: (previous) => ({ ...previous, options: fromVersion1(previous.options) }),
  },
  load,
};

/**
 * The treemap (ADR 0442): what each part of something is worth by how much it takes, alone or inside
 * of what it belongs to, and what moved each one.
 */
import type {
  DataDeclaration,
  LocalizedText,
  SlotDeclaration,
  WidgetDefinition,
  WidgetVersion,
} from "@mixto/widgets";
import { ABBREVIATE, FORMATS, MAX_DECIMALS } from "@mixto/widgets-kit/choices";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { ABBREVIATE_VALUE_LABELS, FORMAT_VALUE_LABELS } from "@mixto/widgets-kit/option-labels";
import {
  count,
  FACTS_SECTION,
  LIST_VALUE_LABELS,
  LOOK_SECTIONS,
  PARTS_ASKS,
  PARTS_FIELDS,
  PARTS_LABELS,
  PARTS_PANEL,
  PARTS_SLOTS,
  PARTS_VALUE_LABELS,
  WHOLE_SECTION,
} from "@mixto/widgets-kit/parts/schema";
import { z } from "zod";
import { load } from "./client";
import {
  DEFAULT_OPTIONS,
  FIGURES,
  ITEMS_BEFORE,
  LABELS_BEFORE,
  MAX_FIGURES,
  MAX_ITEMS,
  MIN_ITEMS,
  NEW_FIGURE,
  SAYS,
  STRENGTHS,
} from "./options";
import { fromVersion1 } from "./upgrade";

const [COLORS, POINTING, NUMBERS] = LOOK_SECTIONS;

const t = (es: string, en: string): LocalizedText => ({ es, en });

// With two fields, the first one is the part and the second one what is inside it.
const CATEGORY: SlotDeclaration = {
  label: t("Parte (o grupo y parte)", "Part (or group and part)"),
  min: 1,
  max: 2,
  roles: PARTS_SLOTS.category.roles,
  types: PARTS_SLOTS.category.types,
  named: true,
};

const DATA: DataDeclaration = {
  required: true,
  compare: false,
  slots: { category: CATEGORY, value: PARTS_SLOTS.value },
  extra: {},
  // What each rectangle is a share of, and what each group says of its own (ADR 0403).
  wholes: { whole: {}, groups: { category: 1 } },
};

const v1: WidgetVersion = {
  size: {
    phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 4 } },
    tablet: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
    desktop: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
  },
  data: DATA,
  // The click on a rectangle (ADR 0195 and 0205): its row and, as value, the value field.
  events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
  areas: null,
  options: z.strictObject({
    labels: z.enum(LABELS_BEFORE).default("value"),
    maxItems: z.number().int().min(MIN_ITEMS).max(MAX_ITEMS).default(ITEMS_BEFORE),
    format: z.enum(FORMATS).default("auto"),
    decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
    abbreviate: z.enum(ABBREVIATE).default("auto"),
  }),
  optionLabels: {
    labels: t("Qué dice cada rectángulo", "What each rectangle says"),
    maxItems: t(
      "Rectángulos a la vista (el resto se junta)",
      "Rectangles shown (the rest are merged)",
    ),
    format: t("Formato del valor", "Value format"),
    decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
    abbreviate: t("Abreviar el valor", "Abbreviate the value"),
  },
  valueLabels: {
    labels: {
      value: t("El nombre y el valor", "The name and the value"),
      share: t("El nombre y su parte del total", "The name and its share"),
      name: t("Solo el nombre", "Just the name"),
    },
    format: FORMAT_VALUE_LABELS,
    abbreviate: ABBREVIATE_VALUE_LABELS,
  },
  // Configured on screen (ADR 0354).
  panel: {
    sections: [
      { label: t("Apariencia", "Appearance"), options: ["labels", "maxItems"] },
      { label: t("Números", "Numbers"), options: ["format", "decimals", "abbreviate"] },
    ],
    labels: {
      format: t("Formato", "Format"),
      decimals: t("Decimales", "Decimals"),
      abbreviate: t("Abreviar el valor", "Abbreviate the value"),
    },
  },
};

const figures = (of: readonly { readonly says: (typeof FIGURES)[number] }[]) =>
  z
    .array(z.strictObject({ says: z.enum(FIGURES).default(NEW_FIGURE) }))
    .max(MAX_FIGURES)
    .default([...of]);

/**
 * Version 2 (ADR 0442): each rectangle says what moved it, and what is too small to say its name goes
 * with the others like it under one title, where it is still seen.
 */
const v2: WidgetVersion = {
  ...v1,
  size: {
    phone: { min: { w: 12, h: 2 }, recommended: { w: 12, h: 4 } },
    tablet: { min: { w: 4, h: 2 }, recommended: { w: 6, h: 4 } },
    desktop: { min: { w: 3, h: 2 }, recommended: { w: 6, h: 4 } },
  },
  data: { ...DATA, compare: true },
  options: z.strictObject({
    says: z.enum(SAYS).default(DEFAULT_OPTIONS.says),
    strength: z.enum(STRENGTHS).default(DEFAULT_OPTIONS.strength),
    figures: figures(DEFAULT_OPTIONS.figures),
    titles: figures(DEFAULT_OPTIONS.titles),
    gather: z.boolean().default(DEFAULT_OPTIONS.gather),
    maxParts: count(MIN_ITEMS, MAX_ITEMS),
    ...PARTS_FIELDS,
  }),
  optionLabels: {
    says: t("Qué dice la fuerza del color", "What the strength of the color says"),
    strength: t("Fuerza del color, si no dice nada", "Strength of the color, if it says nothing"),
    figures: t(
      "Lo que dice cada rectángulo bajo su nombre, en su orden",
      "What each rectangle says under its name, in its order",
    ),
    "figures.*.says": t("Qué dice", "What it says"),
    titles: t(
      "Lo que se dice junto a cada título, en su orden",
      "What is said beside each title, in its order",
    ),
    "titles.*.says": t("Qué dice", "What it says"),
    gather: t(
      "Poner bajo un título los que son muy chicos para decir su nombre",
      "Put the ones that are too small to say their name under a title",
    ),
    maxParts: t(
      "Rectángulos a la vista (el resto se junta)",
      "Rectangles shown (the rest are gathered)",
    ),
    ...PARTS_LABELS,
  },
  valueLabels: {
    says: {
      change: t("Lo que cambió", "What changed"),
      half: t("Las que hacen la mitad", "The ones that make half"),
      none: t("Nada, solo las partes", "Nothing, only the parts"),
    },
    strength: { soft: t("Suave", "Soft"), full: t("Lleno", "Full") },
    "figures.*.says": LIST_VALUE_LABELS["columns.*.says"],
    "titles.*.says": LIST_VALUE_LABELS["columns.*.says"],
    ...PARTS_VALUE_LABELS,
  },
  askOnAdd: PARTS_ASKS,
  panel: {
    ...PARTS_PANEL,
    compared: [...PARTS_PANEL.compared, "goneName"],
    sections: [
      {
        label: t("Rectángulos", "Rectangles"),
        options: ["figures", "says", "strength", "maxParts"],
      },
      // What has a title: each part with others inside, and the ones that were gathered.
      { label: t("Grupos", "Groups"), options: ["titles", "gather", "restName"] },
      WHOLE_SECTION,
      FACTS_SECTION,
      COLORS,
      // Only the details say what the figure is.
      { ...POINTING, options: ["showCard", "nowName", "cardShare"] },
      NUMBERS,
    ],
    ordered: ["facts", "figures", "titles"],
    add: {
      ...PARTS_PANEL.add,
      figures: t("Agregar cifra", "Add a figure"),
      titles: t("Agregar cifra", "Add a figure"),
    },
    labels: {
      ...PARTS_PANEL.labels,
      says: t("El color fuerte dice", "The strong color says"),
      strength: t("Color", "Color"),
      figures: t("Cifra de cada uno", "Figure of each one"),
      titles: t("Cifra junto a cada título", "Figure beside each title"),
      gather: t("Juntar los muy chicos", "Gather the very small ones"),
      maxParts: t("Rectángulos a la vista", "Rectangles shown"),
      nowName: t("Nombre de la cifra, en el detalle", "Name of the figure, in the details"),
    },
    when: {
      ...PARTS_PANEL.when,
      strength: { option: "says", is: "none" },
      nowName: { option: "showCard", is: true },
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "treemap",
    version: 2,
    name: t("Árbol de rectángulos", "Treemap"),
    description: t(
      "Cuánto es cada parte de un total por su área, y qué la hizo subir o bajar.",
      "How much each part of a whole is by its area, and what made it go up or down.",
    ),
    icon: "chart-treemap",
    category: "composition",
    exports: [],
  },
  versions: { 1: v1, 2: v2 },
  upgrades: {
    1: (previous) => ({ ...previous, options: fromVersion1(previous.options) }),
  },
  load,
};

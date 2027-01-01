/**
 * The declarative chart (ADR 0210): the door through which a person or an agent writes a chart the
 * catalog does not bring. The specification is the options below, a closed schema: nothing that is
 * not here is kept, and what is kept is compiled to the chart layer by the same piece as the series
 * widgets, without writing any key of the library.
 */
import { PAGE_NAME_PATTERN } from "@mixto/core";
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import {
  MAX_MARK_LABEL,
  MAX_MARKS,
  MAX_SERIES,
  MAX_SERIES_NAME,
  REFERENCE_KINDS,
} from "@mixto/widgets-kit/series";
import {
  ABBREVIATE_VALUE_LABELS,
  AXIS_SLOT,
  FORM_FIELDS,
  FORMAT_VALUE_LABELS,
  MARK_OPTION_LABELS,
  MARK_OPTIONS,
  MARK_VALUE_LABELS,
  measuresSlot,
  SERIES_SIZE,
} from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import { type LAYER_KINDS, readOptions } from "./options";
import { ruleProblems, VALUES_SLOT } from "./rules";

const t = (es: string, en: string): LocalizedText => ({ es, en });

const name = z.string().max(MAX_SERIES_NAME).default("");
/** A stack is named like the rest of the page; without a stack, `null`. */
const stack = z.string().regex(PAGE_NAME_PATTERN).nullable().default(null);

/**
 * A reference line. Unlike those of the series widgets, here the number goes only in the written
 * value one and there it is required: without it nothing was drawn, and next to a calculation it
 * was ignored, both without notice.
 */
const referenceLabel = z.string().max(MAX_MARK_LABEL).default("");
const computed = REFERENCE_KINDS.filter((kind) => kind !== "value");
const reference = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("value"), label: referenceLabel, value: z.number() }),
  z.strictObject({ kind: z.enum(computed), label: referenceLabel }),
]);

/** A layer: what is drawn with a column. Only area and bars stack. */
const layer = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("line"), name }),
  z.strictObject({ kind: z.literal("area"), name, stack }),
  z.strictObject({ kind: z.literal("bar"), name, stack }),
]);

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "declarative-chart",
    version: 1,
    name: t("Gráfico declarativo", "Declarative chart"),
    description: t(
      "Líneas, áreas y barras sobre un eje de fechas o de categorías, escritas como una especificación que se valida.",
      "Lines, areas and bars along a date or category axis, written as a specification that is validated.",
    ),
    icon: "chart-spline",
    category: "free",
    exports: [],
  },
  versions: {
    1: {
      size: SERIES_SIZE,
      data: {
        required: true,
        compare: false,
        slots: {
          axis: AXIS_SLOT,
          values: {
            ...measuresSlot(t("Valores", "Values"), 1),
            alongside: { options: ["layers"], places: ["annotations.*.series"] },
          },
        },
        extra: {},
      },
      events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
      areas: null,
      // A single value axis, and the legend whenever there are two layers or more: they are chart
      // rules of the base of ADR 0198, not options.
      options: z.strictObject({
        layers: z.array(layer).min(1).max(MAX_SERIES),
        ...FORM_FIELDS,
        ...MARK_OPTIONS,
        references: z.array(reference).max(MAX_MARKS).default([]),
      }),
      optionLabels: {
        layers: t(
          "Capas, una por columna de Valores y en su orden",
          "Layers, one per column of Values and in its order",
        ),
        "layers.*.kind": t("Qué se dibuja", "What is drawn"),
        "layers.*.name": t("Nombre (vacío: el de la columna)", "Name (empty: the column's)"),
        "layers.*.stack": t("Pila (vacío: no se apila)", "Stack (empty: not stacked)"),
        format: t("Formato de los valores", "Value format"),
        decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
        abbreviate: t("Abreviar los valores del eje", "Abbreviate the axis values"),
        ...MARK_OPTION_LABELS,
      },
      valueLabels: {
        "layers.*.kind": {
          line: t("Línea", "Line"),
          area: t("Área", "Area"),
          bar: t("Barras", "Bars"),
        } satisfies Record<(typeof LAYER_KINDS)[number], LocalizedText>,
        format: FORMAT_VALUE_LABELS,
        abbreviate: ABBREVIATE_VALUE_LABELS,
        ...MARK_VALUE_LABELS,
      },
      // Without columns there is nothing to count yet: the slot itself is already asked for.
      check: ({ options, slots }) => {
        const columns = slots[VALUES_SLOT]?.length ?? 0;
        if (columns === 0) return [];
        return ruleProblems(readOptions(options), options, columns).map((found) => ({
          ...found,
          path: ["options", ...found.path],
        }));
      },
    },
  },
  upgrades: {},
  load,
};

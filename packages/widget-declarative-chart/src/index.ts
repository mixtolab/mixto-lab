/**
 * El gráfico declarativo (ADR 0210): la puerta por donde una persona o un agente escribe un gráfico
 * que el catálogo no trae. La especificación son las opciones de abajo, un esquema cerrado: nada
 * que no esté aquí se guarda, y lo que se guarda se compila a la capa de gráficos por la misma pieza
 * que los widgets de series, sin escribir ninguna clave de la librería.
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
import type { LAYER_KINDS } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

const name = z.string().max(MAX_SERIES_NAME).default("");
/** Una pila se nombra como lo demás de la página; sin pila, `null`. */
const stack = z.string().regex(PAGE_NAME_PATTERN).nullable().default(null);

/**
 * Una línea de referencia. A diferencia de las de los widgets de series, aquí el número va solo en
 * la de valor escrito y ahí es obligatorio: sin él no se dibujaba nada, y junto a un cálculo se
 * ignoraba, las dos sin aviso.
 */
const referenceLabel = z.string().max(MAX_MARK_LABEL).default("");
const computed = REFERENCE_KINDS.filter((kind) => kind !== "value");
const reference = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("value"), label: referenceLabel, value: z.number() }),
  z.strictObject({ kind: z.enum(computed), label: referenceLabel }),
]);

/** Una capa: qué se dibuja con una columna. Solo el área y las barras se apilan. */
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
          values: measuresSlot(t("Valores", "Values"), 1),
        },
        extra: {},
      },
      events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
      areas: null,
      // Un solo eje de valores, y la leyenda siempre que haya dos capas o más: son reglas de los
      // gráficos de la base del ADR 0198, no opciones.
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
    },
  },
  upgrades: {},
  load,
};

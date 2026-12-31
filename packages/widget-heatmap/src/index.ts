/** The heat map (ADR 0193): a measure at the crossing of two dimensions, by its color. */
import type { LocalizedText, SlotDeclaration, WidgetDefinition } from "@mixto/widgets";
import { ABBREVIATE, FORMATS, MAX_DECIMALS } from "@mixto/widgets-kit/choices";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { z } from "zod";
import { load } from "./client";
import { DEFAULT_OPTIONS, MAX_COLUMNS, MAX_ROWS, MIN_SIDE, SCALE_FROM } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const dimension = (label: LocalizedText): SlotDeclaration => ({
  label,
  min: 1,
  max: 1,
  roles: ["dimension"],
  types: ["text", "integer", "boolean", "date", "datetime"],
});

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "heatmap",
    version: 1,
    name: t("Mapa de calor", "Heatmap"),
    description: t(
      "Una medida en el cruce de dos dimensiones: más intenso, más alto.",
      "A measure where two dimensions cross: the stronger the color, the higher.",
    ),
    icon: "chart-heatmap",
    category: "relation",
    exports: [],
  },
  versions: {
    1: {
      size: {
        phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 4 } },
        tablet: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
        desktop: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
      },
      data: {
        required: true,
        compare: false,
        slots: {
          x: dimension(t("Columnas", "Columns")),
          y: dimension(t("Filas", "Rows")),
          value: {
            label: t("Valor", "Value"),
            min: 1,
            max: 1,
            roles: ["measure"],
            types: ["integer", "decimal", "float"],
          },
        },
        extra: {},
      },
      // The click on a cell (ADR 0195 and 0205): its row and, as value, the value field.
      events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
      areas: null,
      options: z.strictObject({
        showValues: z.boolean().default(DEFAULT_OPTIONS.showValues),
        showScale: z.boolean().default(DEFAULT_OPTIONS.showScale),
        scaleFrom: z.enum(SCALE_FROM).default(DEFAULT_OPTIONS.scaleFrom),
        maxColumns: z
          .number()
          .int()
          .min(MIN_SIDE)
          .max(MAX_COLUMNS)
          .default(DEFAULT_OPTIONS.maxColumns),
        maxRows: z.number().int().min(MIN_SIDE).max(MAX_ROWS).default(DEFAULT_OPTIONS.maxRows),
        format: z.enum(FORMATS).default("auto"),
        decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
        abbreviate: z.enum(ABBREVIATE).default("auto"),
      }),
      optionLabels: {
        showValues: t("Escribir el valor en cada celda", "Write the value in each cell"),
        showScale: t("Mostrar la escala de color", "Show the color scale"),
        scaleFrom: t("Dónde empieza la escala", "Where the scale starts"),
        maxColumns: t("Columnas a la vista", "Columns shown"),
        maxRows: t("Filas a la vista", "Rows shown"),
        format: t("Formato del valor", "Value format"),
        decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
        abbreviate: t("Abreviar el valor", "Abbreviate the value"),
      },
      valueLabels: {
        scaleFrom: {
          min: t("En el valor más bajo", "At the lowest value"),
          zero: t("En cero", "At zero"),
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
            options: ["showValues", "showScale", "scaleFrom", "maxColumns", "maxRows"],
          },
          { label: t("Números", "Numbers"), options: ["format", "decimals", "abbreviate"] },
        ],
        labels: {
          showValues: t("Valor en cada celda", "Value in each cell"),
          showScale: t("Escala de color", "Color scale"),
          format: t("Formato", "Format"),
          decimals: t("Decimales", "Decimals"),
          abbreviate: t("Abreviar el valor", "Abbreviate the value"),
        },
      },
    },
  },
  upgrades: {},
  load,
};

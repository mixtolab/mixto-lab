/**
 * The donut (ADR 0193): the parts of a total, with the total in the center and its list beside it.
 */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { ABBREVIATE, FORMATS, MAX_DECIMALS } from "@mixto/widgets-kit/choices";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { z } from "zod";
import { load } from "./client";
import {
  DEFAULT_OPTIONS,
  LEGEND_VALUES,
  MAX_SLICES,
  MIN_SLICES,
  SHAPES,
  TOTAL_LABEL_MAX,
} from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "donut",
    version: 1,
    name: t("Dona", "Donut"),
    description: t(
      "Las partes de un total, con el total en el centro.",
      "The parts of a whole, with the total in the middle.",
    ),
    icon: "chart-donut",
    category: "composition",
    exports: [],
  },
  versions: {
    1: {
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
        shape: z.enum(SHAPES).default(DEFAULT_OPTIONS.shape),
        showTotal: z.boolean().default(DEFAULT_OPTIONS.showTotal),
        totalLabel: z.string().max(TOTAL_LABEL_MAX).nullable().default(null),
        showLegend: z.boolean().default(DEFAULT_OPTIONS.showLegend),
        legendValues: z.enum(LEGEND_VALUES).default(DEFAULT_OPTIONS.legendValues),
        maxSlices: z
          .number()
          .int()
          .min(MIN_SLICES)
          .max(MAX_SLICES)
          .default(DEFAULT_OPTIONS.maxSlices),
        format: z.enum(FORMATS).default("auto"),
        decimals: z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null),
        abbreviate: z.enum(ABBREVIATE).default("auto"),
      }),
      optionLabels: {
        shape: t("Forma", "Shape"),
        showTotal: t("Mostrar el total en el centro", "Show the total in the middle"),
        totalLabel: t(
          "Texto bajo el total (vacío: «Total»)",
          "Text under the total (empty: “Total”)",
        ),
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
            options: [
              "shape",
              "showTotal",
              "totalLabel",
              "showLegend",
              "legendValues",
              "maxSlices",
            ],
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
    },
  },
  upgrades: {},
  load,
};

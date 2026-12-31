/** The scatter with quadrants (ADR 0193): two measures per point, split by one line each. */
import type { LocalizedText, SlotDeclaration, WidgetDefinition } from "@mixto/widgets";
import { MAX_DECIMALS } from "@mixto/widgets-kit/choices";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { z } from "zod";
import { load } from "./client";
import {
  DEFAULT_OPTIONS,
  LINES,
  MAX_GROUPS,
  MAX_POINTS,
  MIN_GROUPS,
  MIN_POINTS,
  QUADRANT_NAME_MAX,
} from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const measure = (label: LocalizedText): SlotDeclaration => ({
  label,
  min: 1,
  max: 1,
  roles: ["measure"],
  types: ["integer", "decimal", "float"],
});
const dimension = (label: LocalizedText): SlotDeclaration => ({
  label,
  min: 0,
  max: 1,
  roles: ["dimension"],
  types: ["text", "integer", "boolean", "date", "datetime"],
});
const quadrantName = () => z.string().max(QUADRANT_NAME_MAX).nullable().default(null);
const decimals = () => z.number().int().min(0).max(MAX_DECIMALS).nullable().default(null);
const lineLabels = {
  average: t("En el promedio", "At the average"),
  median: t("En la mediana", "At the median"),
  value: t("En un valor escrito a mano", "At a value set by hand"),
  none: t("Sin línea", "No line"),
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "scatter",
    version: 1,
    name: t("Dispersión con cuadrantes", "Scatter with quadrants"),
    description: t(
      "Un punto por cada elemento según dos medidas, en cuatro cuadrantes.",
      "One point per item by two measures, in four quadrants.",
    ),
    icon: "chart-scatter",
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
          x: measure(t("Eje horizontal", "Horizontal axis")),
          y: measure(t("Eje vertical", "Vertical axis")),
          label: dimension(t("Nombre de cada punto", "Name of each point")),
          group: dimension(t("Grupo (un color por cada uno)", "Group (one color each)")),
        },
        extra: {},
      },
      // The click on a point (ADR 0195 and 0205): only its row, without value (a point is two
      // measures).
      events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
      areas: null,
      options: z.strictObject({
        xLine: z.enum(LINES).default(DEFAULT_OPTIONS.xLine),
        yLine: z.enum(LINES).default(DEFAULT_OPTIONS.yLine),
        xValue: z.number().nullable().default(null),
        yValue: z.number().nullable().default(null),
        topRight: quadrantName(),
        topLeft: quadrantName(),
        bottomLeft: quadrantName(),
        bottomRight: quadrantName(),
        showCounts: z.boolean().default(DEFAULT_OPTIONS.showCounts),
        showLegend: z.boolean().default(DEFAULT_OPTIONS.showLegend),
        xDecimals: decimals(),
        yDecimals: decimals(),
        maxPoints: z
          .number()
          .int()
          .min(MIN_POINTS)
          .max(MAX_POINTS)
          .default(DEFAULT_OPTIONS.maxPoints),
        maxGroups: z
          .number()
          .int()
          .min(MIN_GROUPS)
          .max(MAX_GROUPS)
          .default(DEFAULT_OPTIONS.maxGroups),
      }),
      optionLabels: {
        xLine: t("Línea que parte el eje horizontal", "Line that splits the horizontal axis"),
        yLine: t("Línea que parte el eje vertical", "Line that splits the vertical axis"),
        xValue: t("Valor de la línea horizontal, a mano", "Horizontal split value, by hand"),
        yValue: t("Valor de la línea vertical, a mano", "Vertical split value, by hand"),
        topRight: t(
          "Nombre del cuadrante de arriba a la derecha",
          "Name of the top right quadrant",
        ),
        topLeft: t(
          "Nombre del cuadrante de arriba a la izquierda",
          "Name of the top left quadrant",
        ),
        bottomLeft: t(
          "Nombre del cuadrante de abajo a la izquierda",
          "Name of the bottom left quadrant",
        ),
        bottomRight: t(
          "Nombre del cuadrante de abajo a la derecha",
          "Name of the bottom right quadrant",
        ),
        showCounts: t("Contar los puntos de cada cuadrante", "Count the points in each quadrant"),
        showLegend: t("Mostrar la lista de grupos", "Show the list of groups"),
        xDecimals: t(
          "Decimales del eje horizontal (vacío: los de la columna)",
          "Horizontal axis decimals (empty: the column's)",
        ),
        yDecimals: t(
          "Decimales del eje vertical (vacío: los de la columna)",
          "Vertical axis decimals (empty: the column's)",
        ),
        maxPoints: t("Puntos a la vista", "Points shown"),
        maxGroups: t("Grupos a la vista (el resto se junta)", "Groups shown (the rest are merged)"),
      },
      valueLabels: { xLine: lineLabels, yLine: lineLabels },
      // Configured on screen (ADR 0362).
      panel: {
        sections: [
          {
            label: t("Cuadrantes", "Quadrants"),
            options: [
              "xLine",
              "xValue",
              "yLine",
              "yValue",
              "topRight",
              "topLeft",
              "bottomLeft",
              "bottomRight",
              "showCounts",
            ],
          },
          {
            label: t("Apariencia", "Appearance"),
            options: ["showLegend", "maxPoints", "maxGroups"],
          },
          { label: t("Números", "Numbers"), options: ["xDecimals", "yDecimals"] },
        ],
        labels: {
          xLine: t("Corte del eje horizontal", "Horizontal axis split"),
          yLine: t("Corte del eje vertical", "Vertical axis split"),
          xValue: t("Valor del corte horizontal", "Horizontal split value"),
          yValue: t("Valor del corte vertical", "Vertical split value"),
          topRight: t("Nombre arriba a la derecha", "Top right name"),
          topLeft: t("Nombre arriba a la izquierda", "Top left name"),
          bottomLeft: t("Nombre abajo a la izquierda", "Bottom left name"),
          bottomRight: t("Nombre abajo a la derecha", "Bottom right name"),
          showCounts: t("Puntos por cuadrante", "Points per quadrant"),
          showLegend: t("Lista de grupos", "List of groups"),
          xDecimals: t("Decimales horizontales", "Horizontal decimals"),
          yDecimals: t("Decimales verticales", "Vertical decimals"),
        },
        // A value is only read when its axis is split by hand, and a quadrant needs both splits.
        when: {
          xValue: { option: "xLine", is: "value" },
          yValue: { option: "yLine", is: "value" },
          ...Object.fromEntries(
            ["topRight", "topLeft", "bottomLeft", "bottomRight", "showCounts"].map((option) => [
              option,
              ["xLine", "yLine"].map((axis) => ({
                option: axis,
                is: ["average", "median", "value"],
              })),
            ]),
          ),
        },
        empty: Object.fromEntries(
          ["topRight", "topLeft", "bottomLeft", "bottomRight"].map((option) => [
            option,
            t("Sin nombre", "No name"),
          ]),
        ),
      },
    },
  },
  upgrades: {},
  load,
};

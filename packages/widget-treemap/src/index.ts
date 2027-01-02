/** The treemap (ADR 0193): the parts of a total by their area, in one or two levels. */
import type { LocalizedText, WidgetDefinition } from "@mixto/widgets";
import { ABBREVIATE, FORMATS, MAX_DECIMALS } from "@mixto/widgets-kit/choices";
import { SELECT_EVENT, SELECT_EVENT_DECLARATION } from "@mixto/widgets-kit/control";
import { z } from "zod";
import { load } from "./client";
import { DEFAULT_OPTIONS, LABELS, MAX_ITEMS, MIN_ITEMS } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "treemap",
    version: 1,
    name: t("Árbol de rectángulos", "Treemap"),
    description: t(
      "Las partes de un total por su área, sueltas o dentro de su grupo.",
      "The parts of a whole by their area, alone or inside their group.",
    ),
    icon: "chart-treemap",
    category: "composition",
    exports: [],
  },
  versions: {
    1: {
      size: {
        // A grid row measures 100 px: the drawing gains with height.
        phone: { min: { w: 12, h: 3 }, recommended: { w: 12, h: 4 } },
        tablet: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
        desktop: { min: { w: 4, h: 3 }, recommended: { w: 6, h: 4 } },
      },
      data: {
        required: true,
        compare: false,
        slots: {
          // With two fields, the first is the group and the second, the part inside it.
          category: {
            label: t("Parte (o grupo y parte)", "Part (or group and part)"),
            min: 1,
            max: 2,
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
        // What each rectangle is a share of, and what each group says of its own (ADR 0403).
        wholes: { whole: {}, groups: { category: 1 } },
      },
      // The click on a rectangle (ADR 0195 and 0205): its row and, as value, the value field.
      events: { [SELECT_EVENT]: SELECT_EVENT_DECLARATION },
      areas: null,
      options: z.strictObject({
        labels: z.enum(LABELS).default(DEFAULT_OPTIONS.labels),
        maxItems: z.number().int().min(MIN_ITEMS).max(MAX_ITEMS).default(DEFAULT_OPTIONS.maxItems),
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
          { label: t("Apariencia", "Appearance"), options: ["labels", "maxItems"] },
          { label: t("Números", "Numbers"), options: ["format", "decimals", "abbreviate"] },
        ],
        labels: {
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

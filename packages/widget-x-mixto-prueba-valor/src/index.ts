/**
 * Un widget de prueba para el visor (ADR 0166). Solo existe con `ENABLE_TEST_WIDGETS=1`.
 */
import type { WidgetDefinition } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";

const COLUMN_TYPES = [
  "text",
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "datetime",
  "time",
] as const;

const box = (w: number) => ({ min: { w, h: 2 }, recommended: { w, h: 2 } });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "x-mixto-prueba-valor",
    version: 1,
    name: { es: "Prueba: filas", en: "Test: rows" },
    description: {
      es: "Dibuja las filas que le llegan. Solo para pruebas.",
      en: "Draws the rows it receives. For tests only.",
    },
    icon: "table",
    category: "tables",
    exports: [],
  },
  versions: {
    1: {
      size: { phone: box(12), tablet: box(6), desktop: box(4) },
      data: {
        required: true,
        compare: false,
        slots: {
          values: {
            label: { es: "Columnas", en: "Columns" },
            min: 1,
            max: 5,
            roles: ["dimension", "measure"],
            types: COLUMN_TYPES,
          },
        },
        extra: {},
      },
      events: {},
      areas: null,
      options: z.strictObject({}),
      optionLabels: {},
      valueLabels: {},
    },
  },
  upgrades: {},
  load,
};

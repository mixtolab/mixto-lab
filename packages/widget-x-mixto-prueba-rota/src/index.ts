/**
 * A test widget that breaks: from factory it throws on drawing; `modo` chooses another way (see
 * `component.tsx`). ADR 0166. It only exists with `ENABLE_TEST_WIDGETS=1`.
 */
import type { WidgetDefinition } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";

const box = (w: number) => ({ min: { w, h: 2 }, recommended: { w, h: 2 } });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "x-mixto-prueba-rota",
    version: 1,
    name: { es: "Prueba: roto", en: "Test: broken" },
    description: {
      es: "Lanza un error al dibujarse. Solo para pruebas.",
      en: "Throws while drawing. For tests only.",
    },
    icon: "square",
    category: "content",
    exports: [],
  },
  versions: {
    1: {
      size: { phone: box(12), tablet: box(6), desktop: box(4) },
      data: null,
      events: {},
      areas: null,
      options: z.strictObject({
        modo: z.enum(["dibujo", "espera", "efecto", "bucle"]).default("dibujo"),
      }),
      optionLabels: { modo: { es: "Cómo se rompe", en: "How it breaks" } },
      valueLabels: {
        modo: {
          dibujo: { es: "Lanza al dibujarse", en: "Throws while drawing" },
          espera: { es: "Se suspende para siempre", en: "Suspends forever" },
          efecto: { es: "Lanza en un efecto", en: "Throws in an effect" },
          bucle: { es: "Dibuja sin fin", en: "Redraws forever" },
        },
      },
    },
  },
  upgrades: {},
  load,
};

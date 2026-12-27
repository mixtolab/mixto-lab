/**
 * Un widget de prueba para las imágenes de otro origen (ADR 0212). Solo existe con
 * `ENABLE_TEST_WIDGETS=1`. Declara dos imágenes: una columna de los datos (`photo`) y una
 * dirección escrita por el autor (`logo`).
 */
import { optionFieldRef, type WidgetDefinition } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";

const box = (w: number) => ({ min: { w, h: 2 }, recommended: { w, h: 2 } });

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "x-mixto-prueba-imagen",
    version: 1,
    name: { es: "Prueba: imágenes", en: "Test: images" },
    description: {
      es: "Muestra las imágenes de una columna y una escrita. Solo para pruebas.",
      en: "Shows the images of a column and a written one. For tests only.",
    },
    icon: "image",
    category: "content",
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
            roles: ["dimension"],
            types: ["text"],
          },
        },
        extra: {},
      },
      events: {},
      areas: null,
      options: z.strictObject({
        photo: optionFieldRef(),
        logo: z.string().max(2048).default(""),
      }),
      optionLabels: {
        photo: { es: "Columna con la imagen", en: "Image column" },
        logo: { es: "Imagen escrita", en: "Written image" },
      },
      valueLabels: {},
      images: ["photo", "logo"],
    },
  },
  upgrades: {},
  load,
};

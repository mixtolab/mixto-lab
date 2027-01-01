/** What is worth saying of several things with a goal each, in words (ADR 0311). */
import type { LocalizedText, SlotDeclaration, WidgetDefinition } from "@mixto/widgets";
import { ABBREVIATE } from "@mixto/widgets-kit/choices";
import {
  looksLabels,
  looksValueLabels,
  LOOKS as NAME_LOOKS,
} from "@mixto/widgets-kit/names-schema";
import { ABBREVIATE_VALUE_LABELS } from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import { DEFAULT_OPTIONS, LOOKS, MAX_LIMIT } from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const measure = (label: LocalizedText): SlotDeclaration => ({
  label,
  min: 1,
  max: 1,
  roles: ["measure"],
  types: ["integer", "decimal", "float"],
});

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "findings",
    version: 1,
    name: t("Lo que pasó", "What happened"),
    description: t(
      "Lo que vale la pena decir de varios con su meta, en palabras: quién llegó, quién no y desde cuándo.",
      "What is worth saying of several with a goal, in words: who reached it, who did not and since when.",
    ),
    icon: "list-checks",
    category: "analysis",
    exports: [],
  },
  versions: {
    1: {
      size: {
        phone: { min: { w: 12, h: 1 }, recommended: { w: 12, h: 2 } },
        tablet: { min: { w: 4, h: 1 }, recommended: { w: 6, h: 2 } },
        desktop: { min: { w: 3, h: 1 }, recommended: { w: 5, h: 2 } },
      },
      data: {
        required: true,
        compare: false,
        slots: {
          member: {
            label: t("De quién se habla", "Who it is about"),
            min: 1,
            max: 1,
            roles: ["dimension"],
            types: ["text"],
          },
          axis: {
            label: t(
              "Fechas (vacío: solo sirve la frase)",
              "Dates (empty: only the sentence works)",
            ),
            min: 0,
            max: 1,
            roles: ["dimension"],
            types: ["date", "datetime"],
          },
          value: measure(t("Valor", "Value")),
          goal: { ...measure(t("Meta", "Goal")), goalOf: { slot: "value" } },
        },
        extra: {},
      },
      events: {},
      areas: null,
      options: z.strictObject({
        look: z.enum(LOOKS).default(DEFAULT_OPTIONS.look),
        limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_OPTIONS.limit),
        names: NAME_LOOKS,
        abbreviate: z.enum(ABBREVIATE).default(DEFAULT_OPTIONS.abbreviate),
      }),
      optionLabels: {
        look: t("Cómo se dice", "How it is said"),
        limit: t("Cuántas líneas, como máximo", "How many lines at most"),
        ...looksLabels("names"),
        abbreviate: t("Abreviar los valores", "Abbreviate the values"),
      },
      valueLabels: {
        look: {
          list: t("Una línea por cada uno", "One line for each"),
          sentence: t("Una frase sobre todos", "One sentence about all"),
        },
        abbreviate: ABBREVIATE_VALUE_LABELS,
        ...looksValueLabels("names"),
      },
      panel: {
        sections: [
          { label: t("Qué se dice", "What is said"), options: ["look", "limit", "abbreviate"] },
          {
            label: t("Ícono y color de un nombre", "Icon and color of a name"),
            options: ["names"],
          },
        ],
        labels: {
          limit: t("Líneas, como máximo", "Lines at most"),
          abbreviate: t("Abreviar", "Abbreviate"),
          "names.*.value": t("Nombre, como viene", "Name, as it comes"),
          "names.*.icon": t("Ícono", "Icon"),
        },
        add: { names: t("Agregar un nombre", "Add a name") },
        empty: { "names.*.icon": t("Sin ícono", "No icon") },
        // The list writes no amounts and only lines; the sentence draws no name apart.
        when: {
          limit: { option: "look", is: "list" },
          names: { option: "look", is: "list" },
          abbreviate: { option: "look", is: "sentence" },
        },
      },
      plainWhen: { option: "look", is: "sentence" },
    },
  },
  upgrades: {},
  load,
};

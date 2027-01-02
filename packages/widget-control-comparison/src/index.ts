/**
 * The comparison toggle (task 17 of F2, ADR 0195): which period the page is compared with. It
 * writes a `comparison` variable, the one read by the shapes that compare (`compare.against`).
 * Since version 2 it can also be drawn as one switch (ADR 0297). Since version 3 it can also offer some time
 * before, and what it offers is chosen in the panel, one by one (ADR 0433).
 */
import type { LocalizedText, WidgetDefinition, WidgetVersion } from "@mixto/widgets";
import { z } from "zod";
import { load } from "./client";
import {
  type Comparison,
  DEFAULT_OPTIONS,
  LOOKS,
  MAX_SHIFT,
  OFFERS,
  SHIFT_UNITS,
  SWITCH_TARGETS,
} from "./options";

const t = (es: string, en: string): LocalizedText => ({ es, en });

/** What versions 1 and 2 could offer, in a list. */
const LISTED = ["none", "previous_period", "previous_year"] as const;

const optionsV1 = z.strictObject({
  choices: z
    .array(z.enum(LISTED))
    .min(1)
    .max(LISTED.length)
    .default([...LISTED]),
  showLabel: z.boolean().default(true),
});

const optionsV2 = optionsV1.extend({
  look: z.enum(LOOKS).default("segments"),
  switchTo: z.enum(["previous_year", "previous_period"]).default("previous_year"),
});

const optionsV3 = z.strictObject({
  look: z.enum(LOOKS).default(DEFAULT_OPTIONS.look),
  offerNone: z.boolean().default(DEFAULT_OPTIONS.offerNone),
  offerPreviousPeriod: z.boolean().default(DEFAULT_OPTIONS.offerPreviousPeriod),
  offerPreviousYear: z.boolean().default(DEFAULT_OPTIONS.offerPreviousYear),
  offerShift: z.boolean().default(DEFAULT_OPTIONS.offerShift),
  switchTo: z.enum(SWITCH_TARGETS).default(DEFAULT_OPTIONS.switchTo),
  shiftAmount: z.number().int().min(1).max(MAX_SHIFT).default(DEFAULT_OPTIONS.shiftAmount),
  shiftUnit: z.enum(SHIFT_UNITS).default(DEFAULT_OPTIONS.shiftUnit),
  showLabel: z.boolean().default(DEFAULT_OPTIONS.showLabel),
});

const targets = {
  previous_period: t("Período anterior", "Previous period"),
  previous_year: t("Año anterior", "Previous year"),
};

/** What every version shares; they differ only in their options. */
const base = {
  size: {
    phone: { min: { w: 6, h: 1 }, recommended: { w: 6, h: 2 } },
    tablet: { min: { w: 4, h: 1 }, recommended: { w: 4, h: 1 } },
    desktop: { min: { w: 3, h: 1 }, recommended: { w: 4, h: 1 } },
  },
  data: null,
  events: {
    change: { label: t("Al elegir", "On pick"), point: false, value: ["comparison"] },
  },
  areas: null,
} satisfies Partial<WidgetVersion>;

const optionLabels = {
  choices: t("Qué ofrece", "What it offers"),
  showLabel: t("Mostrar la etiqueta", "Show the label"),
};

const valueLabels = {
  "choices.*": { none: t("Sin comparar", "No comparison"), ...targets },
};

const looks = {
  segments: t("Opciones en fila", "Choices in a row"),
  switch: t("Interruptor", "Switch"),
};

const IN_A_ROW = { option: "look", is: "segments" } as const;

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "control-comparison",
    version: 3,
    name: t("Comparación", "Comparison"),
    description: t(
      "Compara la página con el período anterior, el año anterior o un tiempo antes, o no compares.",
      "Compare the page with the previous period, the previous year or some time before, or don't compare.",
    ),
    icon: "git-compare",
    category: "controls",
    exports: [],
  },
  versions: {
    1: { ...base, options: optionsV1, optionLabels, valueLabels },
    2: {
      ...base,
      options: optionsV2,
      optionLabels: {
        ...optionLabels,
        look: t("Cómo se ve", "Appearance"),
        switchTo: t("El interruptor compara con", "The switch compares with"),
      },
      valueLabels: {
        ...valueLabels,
        look: looks,
        switchTo: targets,
      },
    },
    3: {
      ...base,
      options: optionsV3,
      optionLabels: {
        look: t("Cómo se ve", "Appearance"),
        offerNone: t("Ofrecer «Sin comparar»", "Offer “No comparison”"),
        offerPreviousPeriod: t("Ofrecer el período anterior", "Offer the previous period"),
        offerPreviousYear: t("Ofrecer el año anterior", "Offer the previous year"),
        offerShift: t("Ofrecer un tiempo antes", "Offer some time before"),
        switchTo: t("El interruptor compara con", "The switch compares with"),
        shiftAmount: t("Cuánto antes", "How long before"),
        shiftUnit: t("De qué", "Of what"),
        showLabel: t("Mostrar la etiqueta", "Show the label"),
      },
      valueLabels: {
        look: looks,
        switchTo: { ...targets, shift: t("Un tiempo antes", "Some time before") },
        shiftUnit: {
          day: t("Días", "Days"),
          week: t("Semanas", "Weeks"),
          month: t("Meses", "Months"),
          year: t("Años", "Years"),
        },
      },
      panel: {
        sections: [
          {
            label: t("Qué ofrece", "What it offers"),
            options: [
              "look",
              "offerNone",
              "offerPreviousPeriod",
              "offerPreviousYear",
              "offerShift",
              "switchTo",
              "shiftAmount",
              "shiftUnit",
            ],
          },
          { label: t("Etiqueta", "Label"), options: ["showLabel"] },
        ],
        labels: {
          offerNone: t("Sin comparar", "No comparison"),
          offerPreviousPeriod: targets.previous_period,
          offerPreviousYear: targets.previous_year,
          offerShift: t("Un tiempo antes", "Some time before"),
          switchTo: t("Compara con", "Compares with"),
        },
        when: {
          offerNone: IN_A_ROW,
          offerPreviousPeriod: IN_A_ROW,
          offerPreviousYear: IN_A_ROW,
          offerShift: IN_A_ROW,
          switchTo: { option: "look", is: "switch" },
          showLabel: IN_A_ROW,
        },
      },
    },
  },
  upgrades: {
    // What was built before keeps its row of choices.
    1: (previous) => ({
      ...previous,
      options: { look: "segments", switchTo: "previous_year", ...previous.options },
    }),
    // The same ones it offered, now one by one. One that said none of it offered all of them.
    2: (previous) => {
      const { choices, ...options } = previous.options as Record<string, unknown>;
      if (!Array.isArray(choices)) return { ...previous, options };
      const offers = (Object.keys(OFFERS) as Comparison[]).map((one) => [
        OFFERS[one],
        choices.includes(one),
      ]);
      return { ...previous, options: { ...options, ...Object.fromEntries(offers) } };
    },
  },
  load,
};

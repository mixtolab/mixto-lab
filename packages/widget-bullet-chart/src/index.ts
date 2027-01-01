/**
 * A figure in its range (ADR 0209 and 0376). Until version 1 it was a bullet: a value as a bar, its
 * goal as a stripe and, in the background, the ranges that say whether it is bad, fair or good.
 * Since version 2 whoever builds the page says from where to where each zone goes and which one is
 * good, and it also has dates and several figures at once.
 */
import type {
  LocalizedText,
  SlotDeclaration,
  WidgetDefinition,
  WidgetVersion,
} from "@mixto/widgets";
import { ACCENTS, GOOD_WHEN, MAX_WORD } from "@mixto/widgets-kit/choices";
import {
  ABBREVIATE_VALUE_LABELS,
  ACCENT_VALUE_LABELS,
  FORMAT_VALUE_LABELS,
  GOOD_WHEN_VALUE_LABELS,
} from "@mixto/widgets-kit/option-labels";
import { FORM_FIELDS } from "@mixto/widgets-kit/series-schema";
import { z } from "zod";
import { load } from "./client";
import {
  DEFAULT_LIMIT,
  DRAWINGS,
  FIGURES,
  MAX_LIMIT,
  MIN_LIMIT,
  ORDERS,
  SHOWN,
  TINTS,
} from "./options";
import { MAX_RANGES } from "./scale";
import { withZones } from "./upgrade";
import { MAX_ZONES, STATES } from "./zones";

const t = (es: string, en: string): LocalizedText => ({ es, en });
const measures = (label: LocalizedText, min: number, max: number): SlotDeclaration => ({
  label,
  min,
  max,
  roles: ["measure"],
  types: ["integer", "decimal", "float"],
});

const v1 = {
  size: {
    // A grid row measures 100 px in the factory theme: two fit the figure, the drawing, the
    // scale and the goal. It asks for more width than the card: the bar is read by its length.
    phone: { min: { w: 6, h: 2 }, recommended: { w: 12, h: 2 } },
    tablet: { min: { w: 4, h: 2 }, recommended: { w: 6, h: 2 } },
    desktop: { min: { w: 3, h: 2 }, recommended: { w: 4, h: 2 } },
  },
  data: {
    required: true,
    compare: false,
    slots: {
      value: measures(t("Valor", "Value"), 1, 1),
      goal: { ...measures(t("Meta", "Goal"), 0, 1), goalOf: { slot: "value" } },
      ranges: measures(
        t("Límites de los rangos, de menor a mayor", "Range limits, from low to high"),
        0,
        MAX_RANGES,
      ),
    },
    extra: {},
  },
  events: {},
  areas: null,
  options: z.strictObject({
    goal: z.number().nullable().default(null),
    ranges: z.array(z.number()).max(MAX_RANGES).default([]),
    ...FORM_FIELDS,
    goodWhen: z.enum(GOOD_WHEN).default("up"),
    accent: z.enum(ACCENTS).default("chart1"),
    highlightReached: z.boolean().default(true),
    showGoal: z.boolean().default(true),
    showScale: z.boolean().default(true),
  }),
  optionLabels: {
    goal: t("Meta escrita a mano", "Goal set by hand"),
    ranges: t(
      "Límites de los rangos escritos a mano (hasta tres)",
      "Range limits set by hand (up to three)",
    ),
    format: t("Formato del valor", "Value format"),
    decimals: t("Decimales (vacío: los de la columna)", "Decimals (empty: the column's)"),
    abbreviate: t("Abreviar el valor", "Abbreviate the value"),
    goodWhen: t("Qué dirección es buena", "Which direction is good"),
    accent: t("Color de la barra", "Bar color"),
    highlightReached: t("Marcar la meta cumplida", "Highlight a reached goal"),
    showGoal: t("Mostrar el avance hacia la meta", "Show the progress toward the goal"),
    showScale: t(
      "Mostrar el comienzo y el final de la escala",
      "Show where the scale starts and ends",
    ),
  },
  valueLabels: {
    format: FORMAT_VALUE_LABELS,
    abbreviate: ABBREVIATE_VALUE_LABELS,
    goodWhen: GOOD_WHEN_VALUE_LABELS,
    accent: ACCENT_VALUE_LABELS,
  },
} satisfies WidgetVersion;

const { ranges: _ranges, ...kept } = v1.options.shape;
const { ranges: _label, ...labels } = v1.optionLabels;

/** Those that say where a figure is in its range: all of them but the bullet of version 1. */
const RANGED = { option: "form", is: ["auto", "path", "scale"] } as const;
const DATED = { option: "form", is: ["auto", "path"] } as const;
const BULLET = { option: "form", is: "plain" } as const;

/**
 * Version 2 (ADR 0376): each zone says from where it goes, what it is called and whether it is good
 * to be in it. With dates, the figure goes along them over its zones; with a name per row, each one
 * goes on its line and all of them over the same lane; alone, on one scale. One made before keeps
 * its bullet, which can still be chosen.
 */
const v2: WidgetVersion = {
  ...v1,
  size: {
    phone: { min: v1.size.phone.min, recommended: { w: 12, h: 4 } },
    tablet: { min: v1.size.tablet.min, recommended: { w: 8, h: 4 } },
    desktop: { min: v1.size.desktop.min, recommended: { w: 6, h: 4 } },
  },
  data: {
    ...v1.data,
    slots: {
      ...v1.data.slots,
      ranges: measures(
        t(
          "Límites que trae cada fila (vacío: los que se escriben)",
          "Limits that each row brings (empty: those set by hand)",
        ),
        0,
        MAX_RANGES,
      ),
      axis: {
        label: t("Fecha (dice desde cuándo)", "Date (says since when)"),
        min: 0,
        max: 1,
        roles: ["dimension"],
        types: ["date", "datetime"],
      },
      label: {
        label: t("Nombre (uno por línea)", "Name (one per line)"),
        min: 0,
        max: 1,
        roles: ["dimension"],
        types: ["text", "integer", "boolean", "date"],
      },
    },
  },
  // What the ranges by hand said, their zones say: the conversion writes them.
  options: z.strictObject({
    ...kept,
    scaleTo: z.number().nullable().default(null),
    form: z.enum(DRAWINGS).default("auto"),
    zones: z
      .array(
        z.strictObject({
          name: z.string().max(MAX_WORD).default(""),
          from: z.number().nullable().default(null),
          is: z.enum(STATES).default("good"),
        }),
      )
      .max(MAX_ZONES)
      .default([]),
    tint: z.enum(TINTS).default("good"),
    fillOut: z.boolean().default(true),
    redOut: z.boolean().default(true),
    showFarthest: z.boolean().default(true),
    order: z.enum(ORDERS).default("out"),
    shown: z.enum(SHOWN).default("all"),
    limit: z.number().int().min(MIN_LIMIT).max(MAX_LIMIT).default(DEFAULT_LIMIT),
    showSummary: z.boolean().default(true),
    figures: z.enum(FIGURES).default("table"),
    showBack: z.boolean().default(true),
    showCard: z.boolean().default(true),
  }),
  optionLabels: {
    ...labels,
    accent: t("Color de lo que está en su rango", "Color of what is in its range"),
    goodWhen: t(
      "Con un solo límite, de qué lado está lo bueno",
      "With a single limit, on which side the good one is",
    ),
    showGoal: t("Mostrar la meta", "Show the goal"),
    showScale: t("Escribir los límites", "Write the limits"),
    scaleTo: t(
      "Hasta dónde llega la escala, al menos (vacío: automático)",
      "Up to where the scale goes, at least (empty: automatic)",
    ),
    form: t("Cómo se dibuja", "How it is drawn"),
    zones: t("Los tramos, del más bajo al más alto", "The zones, from the lowest to the highest"),
    "zones.*.name": t(
      "Cómo se llama el tramo (vacío: automático)",
      "What the zone is called (empty: automatic)",
    ),
    "zones.*.from": t(
      "Desde cuánto va (vacío: es el más bajo)",
      "From how much it goes (empty: it is the lowest)",
    ),
    "zones.*.is": t("Qué significa estar ahí", "What it means to be there"),
    tint: t("Qué tramos se pintan", "Which zones are painted"),
    fillOut: t("Rellenar desde el límite cuando está fuera", "Fill from the limit while it is out"),
    redOut: t("Lo que está fuera, en rojo", "What is out, in red"),
    showFarthest: t(
      "Marcar la fecha más lejos de su rango",
      "Mark the date furthest from its range",
    ),
    order: t("Qué nombres van primero", "Which names go first"),
    shown: t("Qué nombres se ven", "Which names are seen"),
    limit: t(
      "Cuántos nombres se ven antes de pedir el resto",
      "How many names are seen before asking for the rest",
    ),
    showSummary: t(
      "Decir arriba dónde está, cuánto falta para volver y cuánto estuvo fuera",
      "Say above where it is, how much is missing to get back and how long it was out",
    ),
    figures: t("Las cifras de cada fecha", "The figures of each date"),
    showBack: t("Decir cuánto falta para volver", "Say how much is missing to get back"),
    showCard: t("Detalle al señalar", "Details on pointing"),
  },
  valueLabels: {
    ...v1.valueLabels,
    goodWhen: {
      up: t("Arriba", "Over it"),
      down: t("Abajo", "Under it"),
      neither: t("Ninguno", "Neither"),
    },
    form: {
      auto: t("Según los datos y el ancho", "By its data and its width"),
      path: t("Fecha a fecha", "Date by date"),
      scale: t("En una escala, con el último valor", "On a scale, with the last value"),
      plain: t("Con viñeta, como antes", "As a bullet, as before"),
    },
    "zones.*.is": {
      good: t("Está bien", "It is fine"),
      watch: t("Hay que mirarlo", "It has to be watched"),
      bad: t("Está mal", "It is wrong"),
    },
    tint: {
      good: t("Solo los buenos", "Only the good ones"),
      all: t("Todos", "All"),
      none: t("Ninguno", "None"),
    },
    order: {
      out: t("Los más lejos de su rango", "Those furthest from their range"),
      name: t("Por nombre", "By name"),
      given: t("Como vienen", "As they come"),
    },
    shown: { all: t("Todos", "All"), out: t("Solo los que están fuera", "Only those out of it") },
    figures: {
      table: t("En una tabla", "In a table"),
      none: t("No se escriben", "They are not written"),
    },
  },
  panel: {
    sections: [
      { label: t("Tramos", "Zones"), options: ["zones", "goodWhen", "goal", "showGoal"] },
      {
        label: t("Dibujo", "Drawing"),
        options: [
          "form",
          "accent",
          "tint",
          "fillOut",
          "redOut",
          "showFarthest",
          "highlightReached",
        ],
      },
      {
        label: t("Si hay varios nombres", "With several names"),
        options: ["order", "shown", "limit"],
      },
      {
        label: t("Cifras", "Figures"),
        options: [
          "showSummary",
          "figures",
          "showBack",
          "showScale",
          "scaleTo",
          "format",
          "decimals",
          "abbreviate",
        ],
      },
      { label: t("Al señalar", "On pointing"), options: ["showCard"] },
    ],
    labels: {
      "zones.*.name": t("Nombre", "Name"),
      "zones.*.from": t("Desde", "From"),
      "zones.*.is": t("Estar ahí", "Being there"),
      goodWhen: t("Con un límite, lo bueno está", "With one limit, good is"),
      goal: t("Meta escrita a mano", "Goal set by hand"),
      showGoal: t("Mostrar la meta", "Show the goal"),
      form: t("Forma", "Shape"),
      accent: t("Color", "Color"),
      tint: t("Tramos con fondo", "Zones with a background"),
      fillOut: t("Rellenar lo que se sale", "Fill what goes out"),
      redOut: t("Rojo al salirse", "Red when out"),
      showFarthest: t("Marcar lo más lejos", "Mark the furthest"),
      highlightReached: t("Verde al cumplir la meta", "Green when the goal is reached"),
      order: t("Primero van", "First go"),
      shown: t("Se ven", "Seen"),
      limit: t("Cuántos se ven", "How many are seen"),
      showSummary: t("Resumen arriba", "Summary above"),
      figures: t("Las de cada fecha", "Those of each date"),
      showBack: t("Cuánto falta para volver", "How much to get back"),
      showScale: t("Los límites", "The limits"),
      scaleTo: t("La escala llega hasta", "The scale goes up to"),
      format: t("Formato", "Format"),
      decimals: t("Decimales", "Decimals"),
      abbreviate: t("Abreviar", "Abbreviate"),
      showCard: t("Mostrar el detalle", "Show the details"),
    },
    add: { zones: t("Agregar un tramo", "Add a zone") },
    empty: { "zones.*.name": t("Automático", "Automatic") },
    when: {
      tint: RANGED,
      fillOut: RANGED,
      redOut: RANGED,
      showFarthest: DATED,
      highlightReached: BULLET,
      order: RANGED,
      shown: RANGED,
      limit: RANGED,
      showSummary: RANGED,
      figures: DATED,
      showBack: RANGED,
      showCard: RANGED,
    },
  },
};

export const widget: WidgetDefinition = {
  manifest: {
    contract: 1,
    type: "bullet-chart",
    version: 2,
    name: t("En su rango", "Within its range"),
    description: t(
      "Si una cifra está donde tiene que estar: en qué tramo va, desde cuándo y cuánto falta para volver.",
      "Whether a figure is where it has to be: in which zone it is, since when and how much to get back.",
    ),
    icon: "chart-bar-big",
    category: "indicators",
    exports: [],
  },
  versions: { 1: v1, 2: v2 },
  upgrades: {
    // One made before keeps its bullet, with its ranges as zones.
    1: (previous) => ({ ...previous, options: withZones(previous.options) }),
  },
  load,
};

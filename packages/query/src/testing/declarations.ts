/**
 * Ayudas de prueba: declaraciones de parámetros con todo en su valor más simple, para que cada
 * prueba escriba solo lo que le importa. Solo para pruebas.
 */
import type { DatasetParameter } from "@mixto/core";

type Of<T extends DatasetParameter["type"]> = Extract<DatasetParameter, { type: T }>;
type Extra<T extends DatasetParameter["type"]> = Partial<Omit<Of<T>, "name" | "type">>;

const common = { label: null, required: false } as const;

export const declare = {
  text: (name: string, extra: Extra<"text"> = {}): Of<"text"> => ({
    name,
    type: "text",
    ...common,
    default: null,
    validation: { minLength: null, maxLength: null },
    ...extra,
  }),
  number: (name: string, extra: Extra<"number"> = {}): Of<"number"> => ({
    name,
    type: "number",
    ...common,
    default: null,
    validation: { min: null, max: null, integer: false },
    ...extra,
  }),
  boolean: (name: string, extra: Extra<"boolean"> = {}): Of<"boolean"> => ({
    name,
    type: "boolean",
    ...common,
    default: null,
    ...extra,
  }),
  date: (name: string, extra: Extra<"date"> = {}): Of<"date"> => ({
    name,
    type: "date",
    ...common,
    default: null,
    validation: { min: null, max: null },
    ...extra,
  }),
  range: (name: string, extra: Extra<"date_range"> = {}): Of<"date_range"> => ({
    name,
    type: "date_range",
    ...common,
    default: null,
    validation: { maxDays: null },
    column: null,
    ...extra,
  }),
  list: (name: string, extra: Extra<"list"> = {}): Of<"list"> => ({
    name,
    type: "list",
    itemType: "text",
    ...common,
    default: null,
    validation: { maxItems: null },
    ...extra,
  }),
  choice: (name: string, values: readonly string[], extra: Extra<"choice"> = {}): Of<"choice"> => ({
    name,
    type: "choice",
    ...common,
    options: values.map((value) => ({ value, label: null })),
    default: null,
    ...extra,
  }),
};

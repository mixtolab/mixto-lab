/** A measure that was already thought out somewhere else, with its formula as the model writes it. */
export interface NewMeasure {
  readonly name: string;
  readonly formula: string;
  readonly percent: boolean;
}

/** What of a model an address opens (ADR 0360): the map says the rest. */
export type ModelPlace =
  | {
      readonly kind: "new-measure";
      /** What it starts with: whoever comes from a table already said it there. */
      readonly measure?: NewMeasure;
    }
  | { readonly kind: "measure"; readonly name: string }
  /** Without a column, the table. */
  | { readonly kind: "table"; readonly table: string; readonly column: string | null }
  | { readonly kind: "calendar" }
  | { readonly kind: "history" };

export function modelPath(id: string, place: ModelPlace | null = null): string {
  const asked = new URLSearchParams();
  if (place?.kind === "measure") asked.set("measure", place.name);
  else if (place?.kind === "table") {
    asked.set("table", place.table);
    if (place.column !== null) asked.set("column", place.column);
  } else if (place !== null) {
    asked.set("open", place.kind);
    if (place.kind === "new-measure" && place.measure !== undefined) {
      asked.set("name", place.measure.name);
      asked.set("formula", place.measure.formula);
      if (place.measure.percent) asked.set("as", "percent");
    }
  }
  const search = asked.toString();
  return `/models/${encodeURIComponent(id)}${search === "" ? "" : `?${search}`}`;
}

/** The addresses of when the screen had tabs still lead to the same. */
const TABS: Readonly<Record<string, ModelPlace>> = {
  measures: { kind: "new-measure" },
  calendar: { kind: "calendar" },
  versions: { kind: "history" },
};
const OPENS: Readonly<Record<string, ModelPlace>> = {
  "new-measure": { kind: "new-measure" },
  calendar: { kind: "calendar" },
  history: { kind: "history" },
};

export function modelPlaceOf(
  search: Readonly<Record<string, string | readonly string[] | undefined>>,
): ModelPlace | null {
  const said = (key: string): string | null => {
    const value = search[key];
    return typeof value === "string" && value !== "" ? value : null;
  };
  const own = (places: Readonly<Record<string, ModelPlace>>, key: string | null) =>
    key !== null && Object.hasOwn(places, key) ? (places[key] ?? null) : null;
  const measure = said("measure");
  if (measure !== null) return { kind: "measure", name: measure };
  const table = said("table");
  if (table !== null) return { kind: "table", table, column: said("column") };
  const found = own(OPENS, said("open")) ?? own(TABS, said("tab"));
  const formula = said("formula");
  if (found?.kind !== "new-measure" || formula === null) return found;
  return {
    ...found,
    measure: { name: said("name") ?? "", formula, percent: said("as") === "percent" },
  };
}

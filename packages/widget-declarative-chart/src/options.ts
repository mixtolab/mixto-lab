/**
 * The declarative chart specification, read in the browser without Zod (ADR 0210). What arrives
 * here already passed the schema of `index.ts` when the page was saved; this reading does not trust
 * that and discards what it does not recognize, without inventing layers. `options.test.ts`
 * compares the two readings.
 */
import { formOf, option, type ValueForm } from "@mixto/widgets-kit/choices";
import { MAX_SERIES, MAX_SERIES_NAME, type Marks, readMarks } from "@mixto/widgets-kit/series";

export const LAYER_KINDS = ["line", "area", "bar"] as const;
export type LayerKind = (typeof LAYER_KINDS)[number];

/** What is drawn with a column of the `values` slot. */
export interface Layer {
  readonly kind: LayerKind;
  /** Empty: the column name. */
  readonly name: string;
  /** Layers with the same stack add up one on top of another. A line never stacks. */
  readonly stack: string | null;
}

export interface DeclarativeOptions {
  readonly layers: readonly Layer[];
  readonly form: ValueForm;
  readonly marks: Marks;
}

const STACK = /^[a-z][a-z0-9_]{0,39}$/;

function readLayer(value: unknown): Layer | null {
  const kind = option(value, "kind");
  if (!(LAYER_KINDS as readonly unknown[]).includes(kind)) return null;
  const given = option(value, "name");
  const pile = option(value, "stack");
  return {
    kind: kind as LayerKind,
    name: typeof given === "string" ? given.slice(0, MAX_SERIES_NAME) : "",
    stack: kind !== "line" && typeof pile === "string" && STACK.test(pile) ? pile : null,
  };
}

/** The layers. A layer that is not recognized cuts the list: none is shifted out of place. */
function readLayers(options: unknown): readonly Layer[] {
  const given = option(options, "layers");
  if (!Array.isArray(given)) return [];
  const out: Layer[] = [];
  for (const value of given.slice(0, MAX_SERIES)) {
    const layer = readLayer(value);
    if (!layer) break;
    out.push(layer);
  }
  return out;
}

export function readOptions(options: unknown): DeclarativeOptions {
  return {
    layers: readLayers(options),
    form: formOf({
      format: option(options, "format"),
      decimals: option(options, "decimals"),
      abbreviate: option(options, "abbreviate"),
    }),
    marks: readMarks(options),
  };
}

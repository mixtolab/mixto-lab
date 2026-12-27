/**
 * La especificación del gráfico declarativo, leída en el navegador sin Zod (ADR 0210). Lo que llega
 * aquí ya pasó el esquema de `index.ts` al guardarse la página; esta lectura no confía en eso y
 * descarta lo que no reconoce, sin inventar capas. `options.test.ts` compara las dos lecturas.
 */
import { formOf, option, type ValueForm } from "@mixto/widgets-kit/choices";
import { MAX_SERIES, MAX_SERIES_NAME, type Marks, readMarks } from "@mixto/widgets-kit/series";

export const LAYER_KINDS = ["line", "area", "bar"] as const;
export type LayerKind = (typeof LAYER_KINDS)[number];

/** Lo que se dibuja con una columna de la ranura `values`. */
export interface Layer {
  readonly kind: LayerKind;
  /** Vacío: el nombre de la columna. */
  readonly name: string;
  /** Las capas con la misma pila se suman una encima de otra. Una línea nunca se apila. */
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

/** Las capas. Una capa que no se reconoce corta la lista: no se corre ninguna de lugar. */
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

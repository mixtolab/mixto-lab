/**
 * La moneda y la unidad de una fórmula (ADR 0228, punto 7.4; ADR 0223): se siguen como un tipo más.
 * Juntar dólares con pesos, o kilos con cajas, daría un número que no dice nada, y nadie lo notaría.
 *
 * Lo que no dice en qué está (un número escrito, una variable, una columna sin declarar) no contradice a
 * nadie: el resultado queda en lo que dijo el otro lado.
 *
 * Se siguen los dos lados de una división. Clientes por dólar y clientes por euro no se suman aunque
 * nadie haya dicho en qué están los clientes: olvidar lo de abajo sería juntarlos sin aviso.
 */
import type { Magnitude } from "../format";

/** En qué está una cifra: `of`, arriba de la división; `per`, abajo («dólares por kilo»). */
export interface FormulaMagnitude {
  readonly of: Magnitude | null;
  readonly per: Magnitude | null;
  /**
   * La moneda cambia de una fila a otra: la dice una columna (ADR 0225, punto 3.9). Entonces un número
   * escrito no se le puede sumar ni comparar, porque no se sabe en qué moneda está.
   */
  readonly varies?: true;
}

/** La de una cifra simple. `null` es que no dice nada. */
export const simpleMagnitude = (of: Magnitude | null, varies = false): FormulaMagnitude | null =>
  of && (varies ? { of, per: null, varies } : { of, per: null });

/**
 * Con qué se muestra el resultado, o `null`. Un precio (dólares por kilo) se muestra en su moneda. Lo que
 * está abajo nunca se muestra como si fuera la cifra, y kilos por caja no son kilos.
 */
export function shownMagnitude(magnitude: FormulaMagnitude | null): Magnitude | null {
  if (!magnitude?.of) return null;
  return magnitude.of.kind === "currency" || magnitude.per === null ? magnitude.of : null;
}

/**
 * Qué hace cada función con la moneda o unidad de lo que recibe:
 * - `join`: tienen que ser la misma, y es la del resultado.
 * - `compare`: tienen que ser la misma, y el resultado no lleva ninguna.
 * - `keep`: la de lo primero que recibe.
 * - `multiply` y `divide`: ver `product`.
 * La que no está no la entrega: cuenta, un texto, una fecha o una variación.
 */
const RULES = {
  add: "join",
  subtract: "join",
  if: "join",
  case: "join",
  ifempty: "join",
  equal: "compare",
  not_equal: "compare",
  less: "compare",
  less_or_equal: "compare",
  greater: "compare",
  greater_or_equal: "compare",
  in: "compare",
  negate: "keep",
  abs: "keep",
  round: "keep",
  floor: "keep",
  ceiling: "keep",
  sum: "keep",
  average: "keep",
  min: "keep",
  max: "keep",
  total: "keep",
  running: "keep",
  compared: "keep",
  multiply: "multiply",
  divide: "divide",
} as const;
type Rule = (typeof RULES)[keyof typeof RULES];
const RULE_OF: ReadonlyMap<string, Rule> = new Map(Object.entries(RULES));

/** Las que piden que lo que reciben esté en lo mismo. */
export const joinsMagnitudes = (fn: string): boolean => {
  const rule = RULE_OF.get(fn);
  return rule === "join" || rule === "compare";
};

const same = (a: Magnitude, b: Magnitude) => a.kind === b.kind && a.name === b.name;
const isMoney = (one: Magnitude | null) => one?.kind === "currency";

export type MagnitudeResult =
  | { readonly ok: true; readonly magnitude: FormulaMagnitude | null }
  /** `at`: cuál de los que recibe no calza; `with`: con quién. */
  | {
      readonly ok: false;
      readonly at: number;
      readonly with: FormulaMagnitude;
      readonly found: FormulaMagnitude;
    };

/**
 * Si dos que dicen algo se pueden juntar. Lo que un lado calla no contradice al otro (un precio declarado
 * solo en dólares se compara con dólares por kilo), salvo una moneda abajo: algo por dólar y algo que no
 * lo es nunca son lo mismo.
 */
function agree(a: FormulaMagnitude, b: FormulaMagnitude): boolean {
  if (a.of && b.of && !same(a.of, b.of)) return false;
  if (a.per && b.per) return same(a.per, b.per);
  return !isMoney(a.per) && !isMoney(b.per);
}

/** La mezcla de dos, con su aviso de que cambia por fila si alguna lo traía y queda una moneda. */
function made(
  { of, per }: FormulaMagnitude,
  ...from: readonly FormulaMagnitude[]
): FormulaMagnitude {
  const varies = from.some((one) => one.varies) && (isMoney(of) || isMoney(per));
  return varies ? { of, per, varies } : { of, per };
}
const joined = (a: FormulaMagnitude, b: FormulaMagnitude): FormulaMagnitude =>
  made({ of: a.of ?? b.of, per: a.per ?? b.per }, a, b);

/**
 * Multiplicar; dividir es multiplicar por lo de abajo arriba. Lo que está en los dos lados se va: entre
 * montos de la misma moneda queda un número, y dólares por kilo por kilos son dólares. No puede quedar más
 * de una moneda: un monto por otro no es nada, y dólares por euro es una tasa, que va en el modelo.
 *
 * Precio por cantidad es un monto: la moneda se queda y la unidad se va, porque un precio casi nunca dice
 * por qué unidad es. Entre dos unidades sale otra que nadie nombró, y no se sigue.
 */
function product(a: FormulaMagnitude, b: FormulaMagnitude): FormulaMagnitude | "mixed" | null {
  const above = [a.of, b.of].filter((one) => one !== null);
  const below: Magnitude[] = [];
  for (const one of [a.per, b.per]) {
    if (one === null) continue;
    const at = above.findIndex((other) => same(other, one));
    if (at < 0) below.push(one);
    else above.splice(at, 1);
  }
  if ([...above, ...below].filter(isMoney).length > 1) return "mixed";
  const left = (side: readonly Magnitude[]) =>
    side.find(isMoney) ?? (side.length === 1 ? (side[0] ?? null) : null);
  const [of, per] = [left(above), left(below)];
  return of || per ? made({ of, per }, a, b) : null;
}

/** `args`: en qué está cada valor que recibe la función; `null`, no lo dice o no es una cifra. */
export function magnitudeOfCall(
  fn: string,
  args: readonly (FormulaMagnitude | null)[],
): MagnitudeResult {
  const rule = RULE_OF.get(fn);
  if (rule === undefined) return { ok: true, magnitude: null };
  const [first = null, second = null] = args;
  if (rule === "keep") return { ok: true, magnitude: first };
  if (rule === "multiply" || rule === "divide") {
    const turned =
      second && rule === "divide" ? { ...second, of: second.per, per: second.of } : second;
    if (!first || !turned) return { ok: true, magnitude: first ?? turned };
    const magnitude = product(first, turned);
    if (magnitude !== "mixed") return { ok: true, magnitude };
    return { ok: false, at: 1, with: first, found: second ?? turned };
  }
  let shared: FormulaMagnitude | null = null;
  for (const [at, found] of args.entries()) {
    if (!found) continue;
    if (shared !== null && !agree(shared, found)) return { ok: false, at, with: shared, found };
    shared = shared === null ? found : joined(shared, found);
  }
  return { ok: true, magnitude: rule === "join" ? shared : null };
}

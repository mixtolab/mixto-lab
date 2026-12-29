/**
 * The currency and unit of a formula (ADR 0228, point 7.4; ADR 0223): they are tracked like one more
 * type. Joining dollars with pesos, or kilos with boxes, would give a number that says nothing, and
 * nobody would notice.
 *
 * What does not say what it is in (a written number, a variable, an undeclared column) contradicts
 * nobody: the result is left in what the other side said.
 *
 * Both sides of a division are tracked. Customers per dollar and customers per euro are not added up
 * even if nobody said what the customers are in: forgetting the bottom would be joining them without
 * warning.
 */
import type { Magnitude } from "../format";

/** What a figure is in: `of`, above the division; `per`, below («dollars per kilo»). */
export interface FormulaMagnitude {
  readonly of: Magnitude | null;
  readonly per: Magnitude | null;
  /**
   * The currency changes from one row to another: a column says it (ADR 0225, point 3.9). Then a
   * written number cannot be added to it or compared with it, because it is not known in which
   * currency it is.
   */
  readonly varies?: true;
}

/** That of a simple figure. `null` means it says nothing. */
export const simpleMagnitude = (of: Magnitude | null, varies = false): FormulaMagnitude | null =>
  of && (varies ? { of, per: null, varies } : { of, per: null });

/**
 * What the result is shown with, or `null`. A price (dollars per kilo) is shown in its currency. What is
 * below is never shown as if it were the figure, and kilos per box are not kilos.
 */
export function shownMagnitude(magnitude: FormulaMagnitude | null): Magnitude | null {
  if (!magnitude?.of) return null;
  return magnitude.of.kind === "currency" || magnitude.per === null ? magnitude.of : null;
}

/**
 * What each function does with the currency or unit of what it receives:
 * - `join`: they have to be the same, and it is that of the result.
 * - `compare`: they have to be the same, and the result carries none.
 * - `keep`: that of the first thing it receives.
 * - `multiply` and `divide`: see `product`. One that is not there does not deliver it: a count, a
 *   text, a date or a change.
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

/** Those that require what they receive to be in the same. */
export const joinsMagnitudes = (fn: string): boolean => {
  const rule = RULE_OF.get(fn);
  return rule === "join" || rule === "compare";
};

const same = (a: Magnitude, b: Magnitude) => a.kind === b.kind && a.name === b.name;
const isMoney = (one: Magnitude | null) => one?.kind === "currency";

export type MagnitudeResult =
  | { readonly ok: true; readonly magnitude: FormulaMagnitude | null }
  /** `at`: which of the ones received does not fit; `with`: with which. */
  | {
      readonly ok: false;
      readonly at: number;
      readonly with: FormulaMagnitude;
      readonly found: FormulaMagnitude;
    };

/**
 * Whether two that say something can be joined. What one side does not say does not contradict the other
 * (a price declared only in dollars is compared with dollars per kilo), except a currency below:
 * something per dollar and something that is not are never the same.
 */
function agree(a: FormulaMagnitude, b: FormulaMagnitude): boolean {
  if (a.of && b.of && !same(a.of, b.of)) return false;
  if (a.per && b.per) return same(a.per, b.per);
  return !isMoney(a.per) && !isMoney(b.per);
}

/**
 * The mix of two, with its notice that it changes per row if either brought it and a currency
 * remains.
 */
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
 * Multiplying; dividing is multiplying by the bottom on top. What is on both sides goes: between amounts
 * of the same currency a number remains, and dollars per kilo times kilos are dollars. No more than one
 * currency can remain: an amount times another is nothing, and dollars per euro is a rate, which goes in
 * the model.
 *
 * Price times quantity is an amount: the currency stays and the unit goes, because a price hardly ever
 * says per which unit it is. Between two units another one comes out that nobody named, and it is not
 * tracked.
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

/**
 * `args`: what each value the function receives is in; `null`, it does not say or it is not a
 * figure.
 */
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

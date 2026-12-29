/**
 * The texts named like a key of `Object.prototype` (ADR 0218). A series name, a stack, a data
 * category or a label can bring them, and the library used them as the key of a common object:
 * `__proto__` contaminated `Object.prototype`, `hasOwnProperty` made the drawing fail and
 * `constructor` left bars undrawn.
 *
 * The Node test (`hostile-text.test.ts`) and that of a real browser
 * (`hostile-text-browser.test.ts`) share it. It imports nothing from the library: in the browser it
 * goes bundled.
 */
import type { ChartOption } from "../option";
import { FIXTURES } from "./fixtures";
import { DECLARED } from "./variants";

/** Each own key of `Object.prototype`, with `__proto__` first. */
export const HOSTILE_TEXTS: readonly string[] = [
  "__proto__",
  ...Object.getOwnPropertyNames(Object.prototype)
    .filter((key) => key !== "__proto__")
    .sort(),
];

/** The keys that are texts coming from a person or from the data. */
const TEXT_KEYS = new Set(["name", "stack", "source", "target"]);
/** The lists of texts: the categories of an axis and the names of the values of a box. */
const TEXT_LISTS = new Set(["data", "dimensions"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The distinct texts of an option, in the order they appear. */
export function textsOf(option: ChartOption): string[] {
  const found = new Set<string>();
  const visit = (value: unknown, key: string, path: string): void => {
    if (typeof value === "string") {
      if (TEXT_KEYS.has(key)) found.add(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string" && TEXT_LISTS.has(key)) found.add(item);
        else visit(item, key, path);
      }
      return;
    }
    if (!isRecord(value)) return;
    for (const [inner, child] of Object.entries(value)) {
      // The keys of the legend selection are series names.
      if (/(^|\.)legend\.selected$/.test(path)) found.add(inner);
      visit(child, inner, path === "" ? inner : `${path}.${inner}`);
    }
  };
  visit(option, "", "");
  return [...found];
}

/**
 * The same option with each text changed for another, wherever it is: as value and as key. A new
 * key is defined, not assigned: `__proto__` stays as an own key, as `JSON.parse` leaves it with
 * what arrives from a saved document.
 */
export function renamed(value: unknown, names: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return names.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => renamed(item, names));
  if (!isRecord(value)) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    Object.defineProperty(copy, names.get(key) ?? key, {
      value: renamed(inner, names),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

export interface HostileCase {
  readonly label: string;
  /**
   * With each hostile text reversed (`__otorp__`): the same letters, of the same width, which are
   * no key of anything. It is what has to be drawn the same.
   */
  readonly control: ChartOption;
  readonly hostile: ChartOption;
  /** Each text of the case with the one it has in the control: `[control, hostile]`. */
  readonly pairs: ReadonlyArray<readonly [string, string]>;
}

const reversed = (text: string) => [...text].reverse().join("");

/** Each sample chart of the layer: those of each series type and those of its declarations. */
export const SAMPLE_CHARTS: ReadonlyArray<readonly [string, ChartOption]> = [
  ...Object.entries(FIXTURES),
  ...Object.entries(DECLARED),
];

/**
 * For each sample chart, one round per each hostile text: in round `r`, text `i` of the chart
 * becomes `HOSTILE_TEXTS[(i + r) % n]`. At the end of the rounds each text of the chart was each of
 * the keys, in every place it is. A chart with more texts than keys goes in batches: in one same
 * drawing two different texts do not end up equal.
 */
export function hostileCases(): HostileCase[] {
  return SAMPLE_CHARTS.flatMap(([label, option]) => casesOf(label, option));
}

/** The cases of a sample chart. */
export function casesOf(label: string, option: ChartOption): HostileCase[] {
  const cases: HostileCase[] = [];
  const size = HOSTILE_TEXTS.length;
  {
    const texts = textsOf(option);
    for (let from = 0; from < texts.length; from += size) {
      const batch = texts.slice(from, from + size);
      for (let round = 0; round < size; round += 1) {
        const names = new Map(
          batch.map((text, i) => [text, HOSTILE_TEXTS[(i + round) % size] ?? text] as const),
        );
        const twins = new Map([...names].map(([text, hostile]) => [text, reversed(hostile)]));
        cases.push({
          label: `${label}, textos ${from + 1} a ${from + batch.length}, vuelta ${round + 1}`,
          control: renamed(option, twins) as ChartOption,
          hostile: renamed(option, names) as ChartOption,
          pairs: batch.map((text) => [twins.get(text) ?? text, names.get(text) ?? text] as const),
        });
      }
    }
  }
  return cases;
}

/**
 * What a drawing cannot change: the own keys of the common prototypes, of the `Object` function and
 * of each method of `Object.prototype`, and what an empty object inherits.
 */
export function globalsSnapshot(): string {
  const methods = Object.getOwnPropertyNames(Object.prototype).flatMap((key) => {
    const value: unknown = Object.getOwnPropertyDescriptor(Object.prototype, key)?.value;
    return typeof value === "function" ? [value] : [];
  });
  const hosts: object[] = [
    Object.prototype,
    Object,
    Function.prototype,
    Array.prototype,
    String.prototype,
    ...methods,
  ];
  const own = hosts.map((host) =>
    Object.getOwnPropertyNames(host)
      .sort()
      .map((key) => `${key}:${typeof Object.getOwnPropertyDescriptor(host, key)?.value}`)
      .join(","),
  );
  const inherited: string[] = [];
  for (const key in {}) inherited.push(key);
  return [...own, `heredadas:${inherited.join(",")}`].join("|");
}

/** The pieces that are not text: a longer text moves things, but does not remove or add pieces. */
export function shapesOf(svg: string): number {
  return (svg.match(/<(?:path|rect|circle|ellipse|polyline|polygon|line|image)\b/g) ?? []).length;
}

/**
 * Where each piece ends up and with what style, texts too, but not what they say. It is compared
 * with the control, which has the same widths: a band shifted to another category does not remove
 * or add pieces, and counting them does not see it. Numbers are rounded: the width of a text is a
 * sum, and reversed its last decimal can change.
 */
export function placesOf(svg: string): string {
  return svg
    .replace(/(<text\b[^>]*>)[^<]*/g, "$1")
    .replace(/-?\d+\.\d+/g, (number) => String(Math.round(Number(number) * 100) / 100));
}

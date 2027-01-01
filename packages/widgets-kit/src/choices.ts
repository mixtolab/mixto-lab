/**
 * The closed lists that widget options share, and how they are read in the browser without Zod.
 * Each widget's schema (`index.ts`) uses these same lists, and its `options.test.ts` checks that
 * the reading here and the schema give the same (ADR 0173 and 0184).
 */

/** Which direction of the change is good: it defines its color. */
export const GOOD_WHEN = ["up", "down", "neither"] as const;
export type GoodWhen = (typeof GOOD_WHEN)[number];

/** What is said large over a chart: nothing, its total or its last value. */
export const HEADLINES = ["none", "total", "last"] as const;
export type Headline = (typeof HEADLINES)[number];

/** All the measures at once, or one at a time: whoever looks chooses which. */
export const MEASURES = ["together", "single"] as const;
export type Measures = (typeof MEASURES)[number];

/** How much each value differs from what it is compared with. */
export const DIFFERENCES = ["none", "amount", "percent", "both"] as const;
export type Differences = (typeof DIFFERENCES)[number];

/** The shape of the value. `auto` is the one the dataset column brings. */
export const FORMATS = ["auto", "number", "percent", "currency"] as const;
export type FormatChoice = (typeof FORMATS)[number];

/** When the value is abbreviated (`1,2 M`). `auto`: from a million. */
export const ABBREVIATE = ["auto", "always", "never"] as const;
export type Abbreviate = (typeof ABBREVIATE)[number];

/** The accent color: a place in the theme's chart palette, never a free color. */
export const ACCENTS = ["chart1", "chart2", "chart3", "chart4", "chart5", "chart6"] as const;
export type Accent = (typeof ACCENTS)[number];

/**
 * The colors of a scale: the one the theme has for how much there is of something, those of its two
 * ends for what is low and what is high, or an accent.
 */
export const TONES = ["scale", "low", "high", ...ACCENTS] as const;
export type Tone = (typeof TONES)[number];
/** Those of one that goes from less to more, and those of each side of one that is split. */
export const SCALE_TONES = ["scale", "low", ...ACCENTS] as const satisfies readonly Tone[];
export const SIDE_TONES = ["low", "high", ...ACCENTS] as const satisfies readonly Tone[];

/**
 * The theme class that paints a stroke with each accent. Written whole: that way Tailwind sees
 * them.
 */
export const ACCENT_STROKE: Readonly<Record<Accent, string>> = {
  chart1: "stroke-chart-1",
  chart2: "stroke-chart-2",
  chart3: "stroke-chart-3",
  chart4: "stroke-chart-4",
  chart5: "stroke-chart-5",
  chart6: "stroke-chart-6",
};

/** The fixed decimals an option admits: the same as a dataset column (ADR 0038). */
export const MAX_DECIMALS = 10;

/** How a value is written: what the person chooses on top of the column setting. */
export interface ValueForm {
  readonly format: FormatChoice;
  /** `null`: those of the column. */
  readonly decimals: number | null;
  readonly abbreviate: Abbreviate;
}

export const DEFAULT_FORM: ValueForm = { format: "auto", decimals: null, abbreviate: "auto" };

/**
 * An option of the object the viewer delivers; `undefined` if there is no object or it does not
 * bring it.
 */
export function option(options: unknown, key: string): unknown {
  return typeof options === "object" && options !== null ? Reflect.get(options, key) : undefined;
}

/** A value of a closed list, or the factory one. */
export function choice<T extends string>(list: readonly T[], value: unknown, fallback: T): T {
  return list.find((item) => item === value) ?? fallback;
}

export function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** The decimals of an option: an integer from 0 to `MAX_DECIMALS`, or `null`. */
export function decimalsOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_DECIMALS
    ? value
    : null;
}

/** The shape of the value some options (or a row indicator) bring. */
export function formOf(options: unknown): ValueForm {
  return {
    format: choice(FORMATS, option(options, "format"), DEFAULT_FORM.format),
    decimals: decimalsOf(option(options, "decimals")),
    abbreviate: choice(ABBREVIATE, option(options, "abbreviate"), DEFAULT_FORM.abbreviate),
  };
}

/** Maximum length of the words whoever builds the page puts in the place of ours. */
export const MAX_WORD = 40;

/** What the figures and the card call things. Empty, as the widget says it in each language. */
export interface FigureWords {
  /** What is looked at, beside what it is compared with. */
  readonly current: string;
  readonly compared: string;
  readonly difference: string;
}

export function readWords(options: unknown): FigureWords {
  const word = (key: string) => {
    const given = option(options, key);
    return typeof given === "string" ? given.trim().slice(0, MAX_WORD) : "";
  };
  return {
    current: word("currentName"),
    compared: word("comparedName"),
    difference: word("differenceName"),
  };
}

/** How far a curved line goes level from each of its points, of the way to the next one. */
export const LINE_BEND = 0.4;

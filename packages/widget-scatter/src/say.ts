/**
 * How what the scatter knows is written (ADR 0413): every figure of a measure in the same form, how
 * far one is from what was expected with no more digits than it means, and what the points are
 * called. It supposes nothing of what the data is about.
 */
import { resolveFormat, type ValueFormatKind } from "@mixto/core/format";
import type { WidgetColumn } from "@mixto/widgets";
import type { ValueForm } from "@mixto/widgets-kit/choices";
import { decimalsIn, toDecimals } from "@mixto/widgets-kit/columns";
import { columnLabel } from "@mixto/widgets-kit/name";
import { oneForm, toNumber, type Writers } from "@mixto/widgets-kit/numbers";
import type { useTranslations } from "next-intl";
import { formOfAxis, type Quadrant, type ScatterOptions } from "./options";
import type { Axis, Names, Point, Reading } from "./read";

export type ScatterTexts = ReturnType<typeof useTranslations<"widgets.scatter">>;
export type SharedTexts = ReturnType<typeof useTranslations<"widgets.shared">>;

export interface AxisSayer {
  readonly title: string;
  /** With its unit, where the figures do not say it. */
  readonly heading: string;
  /** That of a point, as it came, and one that was worked out. */
  readonly of: (point: Point) => string;
  readonly value: (value: number) => string;
  /** Without their unit: in a column, or beside one that has it. */
  readonly bareOf: (point: Point) => string;
  readonly bare: (value: number) => string;
  /** Those of an axis, with the decimals that tell each one from the next. */
  readonly ticks: (values: readonly number[]) => (value: number) => string;
}

export interface Sayer extends Readonly<Record<Axis, AxisSayer>> {
  readonly locale: string;
  readonly t: ScatterTexts;
  readonly shared: SharedTexts;
  /** What was expected, and how far a point is from it: with its sign and its unit, or without the unit. */
  readonly expected: (value: number) => string;
  readonly gap: (value: number) => string;
  readonly bareGap: (value: number) => string;
  readonly count: (count: number) => string;
  /** So many of them, with what they are called. */
  readonly points: (count: number) => string;
  /** What the points are called: several of them, and one. */
  readonly many: string;
  readonly each: string;
  /** What the groups are of. */
  readonly grouped: string;
}

const COUNT = { kind: "number", decimals: 0, compact: false } as const;
const POINTS = { kind: "number", compact: false, signed: true } as const;
/** How many digits of how far something is mean anything. */
const DIGITS = 3;
/** Under this, what is worked out from whole numbers is told with one decimal. */
const SHORT_WAY = 20;
const MOST_DECIMALS = 10;
/** An abbreviated figure of an axis has two decimals at most: «1.25M». */
const SHORT_DECIMALS = 2;

/** How the rows and the groups are called: what `readScatter` asks for. */
export const namesOf = (
  write: Writers,
  columns: { readonly label: WidgetColumn | undefined; readonly group: WidgetColumn | undefined },
  t: ScatterTexts,
  shared: SharedTexts,
): Names => {
  const [label, group] = [write.of(columns.label), write.of(columns.group)];
  const said = (text: string) => (text.trim() === "" ? shared("emptyText") : text);
  return {
    label: (value) => said(label(value)),
    group: (value) => (value === null || value === undefined ? t("noGroup") : said(group(value))),
    numbered: (number) => t("numbered", { number }),
    others: shared("others"),
  };
};

const kindOf = (column: WidgetColumn | undefined, form: ValueForm): ValueFormatKind | null =>
  column
    ? (resolveFormat(column, form.format === "auto" ? {} : { kind: form.format })?.kind ?? null)
    : null;

/** With how many decimals several figures are told apart, and no digit too many. */
function decimalsFor(values: readonly number[], most: number): number {
  const largest = values.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  const size = largest > 0 ? Math.floor(Math.log10(largest)) : 0;
  return Math.max(0, Math.min(most, DIGITS - 1 - size));
}

function axisSayer(
  reading: Reading,
  axis: Axis,
  chosen: ScatterOptions,
  write: Writers,
  t: ScatterTexts,
  fallback: string,
): { readonly say: AxisSayer; readonly form: ValueForm; readonly kind: ValueFormatKind | null } {
  const column = reading.columns[axis];
  const form = oneForm(
    formOfAxis(chosen, axis),
    reading.points.map((point) => point[axis]),
  );
  const kind = kindOf(column, form);
  const plain = column && { ...column, unit: undefined };
  const [whole, bare] = [write.value(column, form), write.value(plain, form)];
  const title = chosen[`${axis}Name`].trim() || columnLabel(column, fallback);
  const unit = kind === "number" ? column?.unit : undefined;
  const numbers = reading.points.map((point) => point[axis]);
  // What is worked out from them has no digits they do not have: one more only when they are small.
  const isSmall = numbers.every((value) => Math.abs(value) < SHORT_WAY);
  const came = decimalsIn(numbers) + (isSmall ? 1 : 0);
  const tidy = (value: number) => toDecimals(value, came) || 0;
  return {
    form,
    kind,
    say: {
      title,
      heading: unit ? t("withUnit", { name: title, unit }) : title,
      of: (point) => whole(point.raw[axis]),
      value: (value) => whole(tidy(value)),
      bareOf: (point) => bare(point.raw[axis]),
      bare: (value) => bare(tidy(value)),
      ticks: (values) => {
        const largest = values.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
        const short = form.abbreviate === "always" && largest > 0;
        const unitOf = short ? 1000 ** Math.max(0, Math.floor(Math.log10(largest) / 3)) : 1;
        const shown = values.map((value) => toDecimals(value / unitOf, MOST_DECIMALS));
        const decimals = decimalsIn(shown) - (kind === "percent" ? 2 : 0);
        return write.value(plain, {
          ...form,
          decimals: Math.max(0, Math.min(short ? SHORT_DECIMALS : MOST_DECIMALS, decimals)),
        });
      },
    },
  };
}

export function sayerOf({
  reading,
  chosen,
  write,
  t,
  shared,
  locale,
}: {
  reading: Reading;
  chosen: ScatterOptions;
  write: Writers;
  t: ScatterTexts;
  shared: SharedTexts;
  locale: string;
}): Sayer {
  const x = axisSayer(reading, "x", chosen, write, t, t("across"));
  const y = axisSayer(reading, "y", chosen, write, t, t("up"));
  const column = reading.columns.y;
  const gaps = reading.points.flatMap(({ gap }) => (gap === null ? [] : [gap]));
  const percent = y.kind === "percent";
  const shown = percent ? gaps.map((gap) => gap * 100) : gaps;
  const came = decimalsIn(reading.points.map(({ raw }) => toNumber(raw.y) ?? 0));
  const fixed = y.form.decimals ?? column?.decimals ?? null;
  const largest = shown.reduce((max, gap) => Math.max(max, Math.abs(gap)), 0);
  const most = Math.max(came - (percent ? 2 : 0), largest < SHORT_WAY ? 1 : 0);
  const decimals = fixed ?? decimalsFor(shown, most);
  // Abbreviated, each one has the decimals of its own size.
  const form: ValueForm = y.form.abbreviate === "always" ? y.form : { ...y.form, decimals };
  const plain = column && { ...column, unit: undefined };
  const inPoints = write.inShape({ ...POINTS, decimals });
  const tidy = (value: number) => toDecimals(value, decimals + (percent ? 2 : 0)) || 0;
  const [amount, signed, bareSigned] = [
    write.value(column, form),
    write.value(column, form, true),
    write.value(plain, form, true),
  ];
  const count = write.inShape(COUNT);
  const given = chosen.pointsName.trim();
  return {
    locale,
    t,
    shared,
    x: x.say,
    y: y.say,
    expected: amount,
    gap: (value) =>
      percent ? t("inPoints", { value: inPoints(tidy(value) * 100) }) : signed(tidy(value)),
    bareGap: (value) => (percent ? inPoints(tidy(value) * 100) : bareSigned(tidy(value))),
    count,
    points: (number) =>
      given === ""
        ? t("counted", { number, count: count(number) })
        : t("countedAs", { count: count(number), name: inSentence(given, locale) }),
    many: given || t("points"),
    each: columnLabel(reading.columns.label, t("point")),
    grouped: columnLabel(reading.columns.group, t("group")),
  };
}

/** A name in the middle of a sentence: with a small letter, unless it is written all in large ones. */
export const inSentence = (name: string, locale: string): string =>
  /^\p{Lu}{2}/u.test(name) ? name : name.charAt(0).toLocaleLowerCase(locale) + name.slice(1);

/** What a part is called: as whoever builds the page says or, if not, by where it is. */
export const cornerOf = (t: ScatterTexts, chosen: ScatterOptions, corner: Quadrant): string =>
  chosen[corner]?.trim() || t(`quadrants.${corner}`);

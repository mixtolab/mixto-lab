/**
 * How what the map draws is written (ADR 0396): each figure in the form of its column, the names of
 * its rows and of its columns, and what fits in a cell.
 */
import type { FormatEnvironment } from "@mixto/core/format";
import type { WidgetColumn } from "@mixto/widgets";
import { decimalsIn, toDecimals } from "@mixto/widgets-kit/columns";
import { columnLabel } from "@mixto/widgets-kit/name";
import { columnsIn, datedResult, namesIn } from "@mixto/widgets-kit/named-columns";
import { oneForm, type Writers } from "@mixto/widgets-kit/numbers";
import type { PlotHead, PlotRoom } from "@mixto/widgets-kit/plot-columns";
import type { useTranslations } from "next-intl";
import type { HeatmapOptions } from "./options";
import type { Cell, Reading } from "./read";

export type HeatmapTexts = ReturnType<typeof useTranslations<"widgets.heatmap">>;
type SharedWords = ReturnType<typeof useTranslations<"widgets.shared">>;
type Environment = FormatEnvironment & { readonly weekStart: number };

export interface Sayer {
  readonly t: HeatmapTexts;
  /** What the figures are of. */
  readonly what: string;
  readonly amount: (value: number) => string;
  /** What comes out of dividing: an average of whole numbers is not one of them. */
  readonly usual: (value: number) => string;
  /** The value that splits, without decimals it does not have. */
  readonly limit: (value: number) => string;
  /** What a whole row or a whole column comes to, all of them in one form. */
  readonly sum: (value: number) => string;
  /** From the longest form to the shortest: a cell takes the first one that fits in all of them. */
  readonly forms: readonly ((value: number) => string)[];
  /** How far one is from another, with its sign and as precise as they are. */
  readonly gap: (value: number, usual: number) => string;
  readonly share: (part: number) => string;
  readonly count: (count: number) => string;
  /** What each column and each row is called on its own, whole. */
  readonly columns: readonly string[];
  readonly rows: readonly string[];
  readonly where: (cell: Pick<Cell, "x" | "y">) => string;
  /** What a whole row comes to is called: what was written or, if nothing was, its total, its average. */
  readonly figure: string;
}

/** Beyond these, a limit only has the noise of its calculation. */
const LONGEST = 6;
/** What comes out of dividing says enough with three figures, and with none that is only a zero. */
const placesOf = (value: number): number => {
  const whole = Math.floor(Math.log10(Math.abs(value) || 1));
  return decimalsIn([toDecimals(value, Math.min(LONGEST, Math.max(0, 2 - whole)))]);
};
/** What two values are apart, without the noise of their calculation: fourteen figures of the larger. */
const apart = (one: number, other: number): number => {
  const whole = Math.ceil(Math.log10(Math.max(Math.abs(one), Math.abs(other)) || 1));
  return toDecimals(one - other, 14 - whole);
};
const COUNT = { kind: "number", decimals: 0, compact: false } as const;
const POINTS = { kind: "number", decimals: 1, compact: false } as const;

/** What the rows, or the columns, are called, whole. */
function namesOf(
  column: WidgetColumn | undefined,
  keys: readonly unknown[],
  write: Writers,
  environment: Environment,
): readonly string[] {
  if (column?.type !== "date") return keys.map(write.of(column));
  const { main, keys: dated } = datedResult(column, undefined, keys, []);
  return namesIn(main, dated, "", write, environment);
}

export interface Heads {
  readonly heads: readonly PlotHead[];
  /** What all of them share, said once: the month of some days. */
  readonly corner: string | null;
}

/** The heads of the columns: a date says only what tells it apart from the others. */
export function headsOf(
  reading: Reading,
  names: readonly string[],
  room: PlotRoom,
  write: Writers,
  environment: Environment,
): Heads {
  const plain = { heads: names.map((text) => ({ text, full: text })), corner: null };
  const { xColumn } = reading;
  if (xColumn?.type !== "date") return plain;
  const keys = reading.columns.map(({ key }) => key);
  const { main, keys: dated } = datedResult(xColumn, undefined, keys, []);
  const [level] = columnsIn(main, dated, "", room, environment, write);
  if (!level) return plain;
  return {
    heads: level.heads.map((head, at) => ({ ...head, full: names[at] ?? head.full })),
    corner: level.corner,
  };
}

export function sayerOf({
  reading,
  chosen,
  write,
  environment,
  t,
  shared,
}: {
  reading: Reading;
  chosen: HeatmapOptions;
  write: Writers;
  environment: Environment;
  t: HeatmapTexts;
  shared: SharedWords;
}): Sayer {
  const { column, cells, columns, rows, whole, kind } = reading;
  const values = cells.map(({ value }) => value);
  const form = oneForm(chosen, values);
  const sums = [...columns, ...rows].flatMap(({ figure }) => (figure === null ? [] : [figure]));
  const sumForm = oneForm(chosen, whole === null ? sums : [...sums, whole]);
  const percent = write.isPercent(column, form);
  const amount = write.value(column, form);
  const divided = column && { ...column, divided: true as const };
  // Abbreviated, or in money, how many decimals it has is a rule of its own.
  const ruled = percent || form.abbreviate === "always" || write.isMoney(column, form);
  const given = column?.decimals ?? null;
  const worked = (value: number, like: readonly number[], withSign = false) => {
    if (ruled) return write.value(divided, form, withSign)(value);
    // What is added is divided here: it may need more of them than what it is made of.
    const own = kind === "total" || given === null ? like.map(placesOf) : [];
    const decimals = form.decimals ?? Math.max(given ?? 0, ...own);
    return write.value(divided, { ...form, decimals }, withSign)(value);
  };
  // What each figure is in is said above and in the card: in a cell it would only take room.
  const bare = column && { ...column, unit: undefined, currency: undefined };
  const points = write.inShape({ ...POINTS, signed: true });
  const inPercent = (decimals: number) => {
    const number = write.inShape({ ...POINTS, decimals, signed: false });
    return (value: number) => number(value * 100);
  };
  const number = { ...form, format: "number" } as const;
  const forms = percent
    ? [amount, inPercent(form.decimals ?? 1), inPercent(0)]
    : [
        amount,
        write.value(bare, number),
        ...(form.abbreviate === "always"
          ? []
          : [
              write.value(bare, { ...number, decimals: 0 }),
              write.value(bare, { ...number, decimals: null, abbreviate: "always" }),
            ]),
      ];
  const said = {
    columns: namesOf(
      reading.xColumn,
      columns.map(({ key }) => key),
      write,
      environment,
    ),
    rows: namesOf(
      reading.yColumn,
      rows.map(({ key }) => key),
      write,
      environment,
    ),
  };
  return {
    ...said,
    t,
    what: columnLabel(column, shared("value")),
    amount,
    usual: (value) => worked(value, [value]),
    limit: (value) => {
      const own = decimalsIn([toDecimals(percent ? value * 100 : value, LONGEST)]);
      return form.abbreviate === "always"
        ? amount(value)
        : write.value(column, { ...form, decimals: own })(value);
    },
    sum: write.value(column, sumForm),
    forms,
    gap: (value, usual) => {
      const gap = apart(value, usual);
      const text = percent
        ? shared("points", { value: points(gap * 100) })
        : worked(gap, [value, usual], true);
      // One that is written as nothing is not more or less than the other.
      return /[1-9]/.test(text.normalize("NFKC")) ? text : t("same");
    },
    share: write.share,
    count: (count) => write.inShape({ ...COUNT, signed: false })(count),
    where: ({ x, y }) => t("where", { row: said.rows[y] ?? "", column: said.columns[x] ?? "" }),
    figure: chosen.sumsName.trim() || t("figure", { kind }),
  };
}

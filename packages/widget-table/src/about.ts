/**
 * What the card of the compact look says of a figure (ADR 0450): what it was, how much it changed,
 * how far it is from its goal, and its place among all the rows. Whoever builds the page chooses
 * which of them, in which order and with which name. Everything comes from the data that arrived:
 * what is not known is left out, and of rows that did not all arrive nothing is said together.
 */
import type { CardContent, CardLine } from "./card";
import { type CellContext, type Sum, sumTexts, type TableColumn } from "./cell";
import { type Facts, figureAt, medianOf, rankOf } from "./facts";
import { shownText } from "./measure";
import type { Fact, FactChoice } from "./options";
import { numeric } from "./rows";
import type { Written } from "./said";
import { TONE_COLOR, toneOf } from "./tone";

export interface About {
  /** What is told, in its order. */
  readonly told: readonly FactChoice[];
  /** How each thing is called. `over`: what is left of a goal that was passed. */
  readonly named: (fact: FactChoice, over?: boolean) => string;
  readonly ranked: (rank: number, total: number) => string;
  readonly context: CellContext;
  readonly facts: (col: TableColumn) => Facts;
  readonly truncated: boolean;
  /** What all the rows add up to in a column; `undefined` if they are not added up. */
  readonly totalOf: (col: TableColumn) => unknown;
}

/** What is said against the other rows, apart from what is said of the figure itself. */
const AMONG: ReadonlySet<Fact> = new Set(["rank", "median", "share"]);

/** A change that goes alone says what it is in. */
const inUnit = (col: TableColumn, text: string, { context }: About): string =>
  col.change?.unit === "points" ? context.texts.points(text) : text;

/** A figure worked out from those of a column, written as that column writes them. */
const again = (col: TableColumn, figure: number, about: About): string =>
  col.said === null ? col.write(figure) : inUnit(col, col.said.again(figure), about);

const fieldName = (col: TableColumn) => col.column.label ?? col.column.name;

/** How much something changed, and the part that is of what it was. */
function changed(
  col: TableColumn,
  written: Written,
  value: unknown,
  before: unknown,
  { context }: About,
): Omit<CardLine, "name"> | null {
  const { moved } = col;
  if (written.change === null || moved === null) return null;
  const by = moved.by?.(value, before) ?? null;
  const text = moved.unit === "points" ? context.texts.points(written.text) : written.text;
  const tone = toneOf(written.change, context.pending ? "neither" : col.own.goodWhen);
  return {
    text: by === null ? text : `${by} · ${text}`,
    ...(tone === "even" ? {} : { tone: TONE_COLOR[tone] }),
  };
}

/** What a figure is worked out from, besides itself: the two of a goal, or the one that changed. */
function madeOf(col: TableColumn, row: readonly unknown[]): readonly CardLine[] {
  if (col.said === null) return [];
  const named = fieldName(col);
  const own = named === col.label ? [] : [{ name: named, text: col.write(row[col.at]) }];
  const other = col.againstColumn;
  return other && col.change !== col.moved
    ? [...own, { name: other.label ?? other.name, text: col.writeAgainst(row[col.againstAt]) }]
    : own;
}

/** What is said of the figure of a row in a column. */
export function aboutCell(
  title: string,
  col: TableColumn,
  row: readonly unknown[],
  index: number,
  about: About,
): CardContent {
  const { told, named, context } = about;
  const value = row[col.at];
  const previous = col.moved === null ? undefined : col.previous?.(index);
  const before = previous === null ? undefined : previous;
  const known = about.facts(col);
  // One alone has no place nor a middle.
  const figure = about.truncated || known.sorted.length < 2 ? null : figureAt(col, row, index);

  const say = (fact: FactChoice): CardLine | null => {
    const line = (text: string): CardLine => ({ name: named(fact), text });
    switch (fact.says) {
      case "before":
        return before === undefined ? null : line(col.write(before));
      case "change": {
        if (before === undefined || col.moved === null) return null;
        const said = changed(col, col.moved.written(value, before), value, before, about);
        return said && { name: named(fact), ...said };
      }
      case "left": {
        const other = col.againstColumn;
        if (col.own.display !== "progress" || !other) return null;
        const left = numeric(row[col.againstAt]) - numeric(value);
        if (!left || !context.comparable(col.column, other)) return null;
        return { name: named(fact, left < 0), text: col.writeAgainst(Math.abs(left)) };
      }
      case "rank":
        return figure === null
          ? null
          : line(about.ranked(rankOf(known, figure), known.sorted.length));
      case "median": {
        const median = figure === null ? null : medianOf(known);
        return median === null ? null : line(again(col, median, about));
      }
      case "share": {
        // A part of a total is one only if all of them add up, and none takes away.
        const total = numeric(about.totalOf(col));
        return figure !== null && col.said === null && total > 0 && (known.sorted[0] ?? 0) >= 0
          ? line(context.progress(figure / total).text)
          : null;
      }
      default:
        return null;
    }
  };
  const lines = told.flatMap((fact) => {
    const said = say(fact);
    return said ? [{ said, among: AMONG.has(fact.says) }] : [];
  });
  const apart = lines.findIndex(({ among }) => among);
  const cut = apart < 0 ? lines.length : apart;
  return {
    title,
    lines: [
      { name: col.label, text: inUnit(col, shownText(col, row, index), about), strong: true },
      ...madeOf(col, row),
      ...lines.slice(0, cut).map(({ said }) => said),
    ],
    among: lines.slice(cut).map(({ said }) => said),
  };
}

/** What is said of a column from its name: between what and what its figures are. */
export function aboutColumn(col: TableColumn, about: About): CardContent | null {
  if (about.truncated) return null;
  const known = about.facts(col);
  const { sorted, missing } = known;
  const say = ({ says }: FactChoice): string | null => {
    const figure =
      says === "high"
        ? sorted.at(-1)
        : says === "low"
          ? sorted[0]
          : says === "median"
            ? (medianOf(known) ?? undefined)
            : undefined;
    if (says === "missing") return missing > 0 ? about.context.count(missing) : null;
    return figure === undefined ? null : again(col, figure, about);
  };
  const lines = about.told.flatMap((fact) => {
    const text = say(fact);
    return text === null ? [] : [{ name: about.named(fact), text }];
  });
  return lines.length > 0 ? { title: col.label, lines } : null;
}

/** What is said of a total or a subtotal. */
export function aboutSum(
  title: string,
  col: TableColumn,
  sum: Sum,
  about: About,
): CardContent | null {
  const { figure, change } = sumTexts(col, sum);
  if (figure === "") return null;
  const before = "text" in sum ? sum.before : col.change === col.moved ? sum.other : undefined;
  const known = before !== undefined && before !== null;
  const lines = about.told.flatMap((fact): readonly CardLine[] => {
    if (!known) return [];
    if (fact.says === "before") return [{ name: about.named(fact), text: col.write(before) }];
    if (fact.says !== "change" || change === null) return [];
    const said = changed(col, change, sum.value, before, about);
    return said ? [{ name: about.named(fact), ...said }] : [];
  });
  return {
    title,
    lines: [{ name: col.label, text: inUnit(col, figure, about), strong: true }, ...lines],
  };
}

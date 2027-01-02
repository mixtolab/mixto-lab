/**
 * How wide is what a column says (ADR 0450), without drawing it. A figure is as wide as its digits
 * are many, so of each size only one is written: 100,000 rows are looked at, and some tens measured.
 */
import { partKey } from "@mixto/widgets-kit/parts";
import type { CellContext, TableColumn } from "./cell";
import { changeAt, figureAt } from "./facts";
import type { FitColumn } from "./fit";
import type { Display, Width } from "./options";
import { isNumeric, ruleOf } from "./rows";

type Rows = readonly (readonly unknown[])[];

/** With which letter something is written. */
export type Letter = "figure" | "strong" | "small" | "head";
/** How wide is a text with that letter, in pixels. */
export type Ruler = (text: string, letter: Letter) => number;

/** A ruler with the letters of the page. What was measured once is not measured again. */
export function rulerOf(fonts: Readonly<Record<Letter, string>>): Ruler | null {
  const canvas = document.createElement("canvas").getContext("2d");
  if (canvas === null) return null;
  const known = new Map<string, number>();
  return (text, letter) => {
    // The figures of a table all measure the same: here each one is as wide as a zero.
    const even = text.replace(/\d/g, "0");
    const key = `${letter} ${even}`;
    let width = known.get(key);
    if (width === undefined) {
      canvas.font = fonts[letter];
      width = canvas.measureText(even).width;
      if (known.size > 20_000) known.clear();
      known.set(key, width);
    }
    return width;
  };
}

/** What a row says in a column, as it is written: the word of its status, its progress, its change. */
export function shownText(col: TableColumn, row: readonly unknown[], index: number): string {
  const value = row[col.at];
  if (col.said !== null) return col.said.text(value, col.other(row, index));
  if (col.own.display === "status") {
    return ruleOf(col.own.rules, value)?.label || col.write(value);
  }
  return col.write(value);
}

/** What makes two figures as wide as each other: their sign, their digits and their decimals. */
function sizeOf(figure: number, value: unknown): string {
  const decimals = /\.(\d+)/.exec(String(value))?.[1]?.length ?? 0;
  const digits = figure === 0 ? 0 : Math.floor(Math.log10(Math.abs(figure)));
  return `${figure < 0 ? "-" : ""}${digits}.${Math.min(6, decimals)}`;
}

/** The widest text of some figures, measuring one of each size. */
function widestFigure(
  rows: Rows,
  figureOf: (row: readonly unknown[], index: number) => number | null,
  sizeAt: (figure: number, row: readonly unknown[]) => string,
  textAt: (row: readonly unknown[], index: number) => string,
  ruler: Ruler,
  letter: Letter,
  /** What is written in place of a missing one; without it, what its cell says. */
  missing?: string,
): number {
  // The largest of each size: what is rounded up may take one more digit.
  const largest = new Map<string, { readonly index: number; readonly figure: number }>();
  let none: string | null = null;
  rows.forEach((row, index) => {
    const figure = figureOf(row, index);
    if (figure === null) {
      none = missing ?? textAt(row, index);
      return;
    }
    const size = sizeAt(figure, row);
    const before = largest.get(size);
    if (!before || Math.abs(figure) > before.figure) {
      largest.set(size, { index, figure: Math.abs(figure) });
    }
  });
  return [...largest.values()].reduce(
    (width, { index }) => {
      const row = rows[index];
      return row ? Math.max(width, ruler(textAt(row, index), letter)) : width;
    },
    // Without its figure a cell says so with a dash, or with words if it is drawn in another way.
    none === null ? 0 : ruler(none, letter),
  );
}

const LONGEST_LETTER = 0.66;

/** How wide is the widest of what a column says in its rows. */
export function widestShown(
  col: TableColumn,
  rows: Rows,
  ruler: Ruler,
  size: number,
  letter: Letter = "figure",
): number {
  const text = (row: readonly unknown[], index: number) => shownText(col, row, index);
  if (isNumeric(col.column)) {
    return widestFigure(
      rows,
      (row, index) => figureAt(col, row, index),
      (figure, row) => sizeOf(figure, col.said === null ? row[col.at] : 0),
      text,
      ruler,
      letter,
      col.own.display === "auto" || col.own.display === "plain" || col.change !== null
        ? "–"
        : undefined,
    );
  }
  if (col.column.type === "date" || col.column.type === "datetime") {
    // Two days of the same month are as wide as each other.
    const months = new Map<string, number>();
    rows.forEach((row, index) => {
      months.set(`${String(row[col.at]).slice(5, 7)} ${String(row[col.at]).length}`, index);
    });
    return [...months.values()].reduce((width, index) => {
      const row = rows[index];
      return row ? Math.max(width, ruler(text(row, index), letter)) : width;
    }, 0);
  }
  let width = 0;
  rows.forEach((row, index) => {
    const written = text(row, index);
    // One that is much shorter is not wider, and is not measured.
    if (written.length * size * LONGEST_LETTER > width) {
      width = Math.max(width, ruler(written, letter));
    }
  });
  return width;
}

/** How wide is the widest change of a column. */
export function widestChange(
  col: TableColumn,
  rows: Rows,
  ruler: Ruler,
  write: (text: string) => string,
): number {
  const { moved } = col;
  if (moved === null) return 0;
  return widestFigure(
    rows,
    (row, index) => changeAt(col, row, index),
    (figure) => sizeOf(figure, 0),
    (row, index) => write(moved.text(row[col.at], col.previous?.(index))),
    ruler,
    "small",
    "–",
  );
}

/** The width where nine in ten names are whole. */
export function mostNames(col: TableColumn, rows: Rows, ruler: Ruler): number {
  const names = rows.map((row, index) => shownText(col, row, index));
  names.sort((a, b) => a.length - b.length);
  const kept = names.slice(0, Math.ceil(names.length * 0.9)).slice(-40);
  return kept.reduce((most, name) => Math.max(most, ruler(name, "figure")), 0);
}

/** What goes beside the text of a cell, by how it is drawn: the mark of a name, that of a status. */
const DRAWING: Partial<Readonly<Record<Display, number>>> = {
  tile: 30,
  avatar: 30,
  glyph: 30,
  square: 30,
  status: 38,
  bar: 72,
};
/** What a total leaves beside its figure, to go under those of its column. */
export const leftBeside = (col: TableColumn): number =>
  col.own.display === "bar" ? (DRAWING.bar ?? 0) : 0;
/** A row over time has no text: it is as wide as it is drawn. */
const TREND = 80;
const BALANCE = { short: 96, long: 176, from: 13 } as const;
/** The width somebody chose: that of a text, and the least of a figure. */
const ASKED: Readonly<Record<Width, { readonly words: number; readonly figures: number } | null>> =
  {
    auto: null,
    narrow: { words: 96, figures: 64 },
    medium: { words: 176, figures: 128 },
    wide: { words: 320, figures: 208 },
  };

/** What a column asks for of the room of the table, in pixels of a page with a 16 px letter. */
export function measured(
  col: TableColumn,
  rows: Rows,
  {
    ruler,
    scale,
    size,
    context,
    name,
    sign,
    clean,
  }: {
    readonly ruler: Ruler;
    /** How big is the letter of this page against that one. */
    readonly scale: number;
    /** The size of its letter, in pixels. */
    readonly size: number;
    readonly context: Pick<CellContext, "trends" | "trendKeyAt" | "comparable" | "texts">;
    /** It is the name of the rows, and this goes before it; `null`: it is not. */
    readonly name: number | null;
    /** What is written over its changes. */
    readonly sign: string;
    /** A change as it is written beside its figure. */
    readonly clean: (text: string) => string;
  },
): FitColumn {
  const { display, width, rules } = col.own;
  const words = (letter: Letter) => widestShown(col, rows, ruler, size, letter);
  const shape = {
    id: col.id,
    figure: col.figure,
    label: col.label,
    group: col.own.group,
    before: name ?? 0,
    asked: ASKED[width]?.[col.figure ? "figures" : "words"] ?? null,
  };
  if (display === "trend" || display === "balance") {
    const longest = rows.reduce((most, row) => {
      const values = context.trends?.get(partKey(row[context.trendKeyAt]));
      return Math.max(most, values?.length ?? 0);
    }, 0);
    const balance = longest > BALANCE.from ? BALANCE.long : BALANCE.short;
    return { ...shape, widest: display === "trend" ? TREND : balance, beside: 0, most: 0 };
  }
  // What a rule paints goes in a stronger letter.
  const letter: Letter = display === "status" ? "head" : rules.length > 0 ? "strong" : "figure";
  let widest = words(letter) / scale;
  if (display === "progress" && !context.comparable(col.column, col.againstColumn)) {
    widest += ruler(context.texts.otherUnit, "figure") / scale + 8;
  }
  const beside =
    col.shows === "both" && col.figure
      ? Math.max(widestChange(col, rows, ruler, clean), ruler(sign, "head")) / scale
      : 0;
  return {
    ...shape,
    widest: widest + (name === null ? (DRAWING[display] ?? 0) : 0),
    beside,
    most: name === null ? 0 : mostNames(col, rows, ruler) / scale + 2,
  };
}

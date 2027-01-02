/**
 * The pieces of the compact look (`compact.tsx`): its air and its tints, the place of each column,
 * and what is drawn in a cell, in a total and over the names.
 */
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { type CellContext, Drawn, NameDrawing, type TableColumn, Value } from "./cell";
import type { Fit, FitTrack, Side } from "./fit";
import type { RowSpace, Width } from "./options";
import type { Written } from "./said";
import { TONE_COLOR, toneOf } from "./tone";

export const LEFT: Readonly<Record<Side, string>> = {
  card: "pl-card",
  4: "pl-1",
  5: "pl-1.25",
  6: "pl-1.5",
  7: "pl-1.75",
  8: "pl-2",
  10: "pl-2.5",
  12: "pl-3",
  14: "pl-3.5",
  18: "pl-4.5",
  20: "pl-5",
};
export const RIGHT: Readonly<Record<Side, string>> = {
  card: "pr-card",
  4: "pr-1",
  5: "pr-1.25",
  6: "pr-1.5",
  7: "pr-1.75",
  8: "pr-2",
  10: "pr-2.5",
  12: "pr-3",
  14: "pr-3.5",
  18: "pr-4.5",
  20: "pr-5",
};

/** The height of a row. On a narrow table, and under a finger, it holds a name in two lines. */
export const ROWS: Readonly<Record<RowSpace, string>> = {
  tight: "[--mx-table-row-height:calc(var(--spacing)*6)]",
  auto: "[--mx-table-row-height:calc(var(--spacing)*7)]",
  loose: "[--mx-table-row-height:calc(var(--spacing)*9)]",
};
export const TOUCHABLE_ROWS = "pointer-coarse:[--mx-table-row-height:calc(var(--spacing)*9)]";
/** Its names go in two lines. */
export const TALL_ROWS = "[--mx-table-row-height:calc(var(--spacing)*9)]";

export const LINE = "border-b-(length:--mx-border-thin)";
export const CELL = `h-(--mx-table-row-height) py-0 font-regular whitespace-nowrap ${LINE}`;
export const BETWEEN = "border-border/60";
/** What stays in sight while the table scrolls sideways covers what goes under it. */
export const PINNED = "sticky left-0 z-2 bg-card bg-linear-to-r";
export const TINT = {
  none: { row: "", pinned: "from-card to-card" },
  stripe: { row: "bg-foreground/2", pinned: "from-foreground/2 to-foreground/2" },
  on: { row: "bg-primary/8", pinned: "from-primary/8 to-primary/8" },
  under: { row: "bg-foreground/3", pinned: "from-foreground/3 to-foreground/3" },
} as const;
export const HOVER = {
  row: "hover:bg-foreground/4",
  pinned: "group-hover/row:from-foreground/4 group-hover/row:to-foreground/4",
} as const;

/** A column with its place once measured; `track` is `null` before that. */
export interface Placed {
  readonly col: TableColumn;
  readonly track: FitTrack | null;
  readonly left: string;
  readonly right: string;
  /** It says a figure, and its change beside it in a cell of its own. */
  readonly beside: boolean;
}

/** The air a column takes before it is known how wide the table is. */
export function placed(cols: readonly TableColumn[], fit: Fit | null): readonly Placed[] {
  const known = new Map(cols.map((col) => [col.id, col]));
  if (fit !== null) {
    return fit.tracks.flatMap((track) => {
      const col = known.get(track.id);
      return col
        ? [
            {
              col,
              track,
              left: LEFT[track.left],
              right: RIGHT[track.right],
              beside: track.beside > 0,
            },
          ]
        : [];
    });
  }
  return cols.map((col, at) => {
    const before = cols[at - 1];
    const starts =
      before !== undefined && col.own.group !== "" && col.own.group !== before.own.group;
    return {
      col,
      track: null,
      left: LEFT[at === 0 ? "card" : starts ? 20 : 7],
      right: RIGHT[at === cols.length - 1 ? "card" : at === 0 ? 10 : 7],
      beside: col.figure && col.shows === "both",
    };
  });
}

/**
 * As wide as was measured: a drawing with nothing in it, a step of the theme high and as wide as its
 * box says for that height. No piece writes its own sizes, which the content policy blocks (ADR 0058).
 */
export const Strut = ({ of: px }: { of: number }) => (
  <svg
    aria-hidden="true"
    data-strut=""
    viewBox={`0 0 ${Math.max(px, 0.01)} 4`}
    className="-mb-1 block h-1 w-auto max-w-none shrink-0"
  />
);

/** The width of each column, over all the rows: what the others say does not change it. */
export const Tracks = ({ tracks }: { tracks: readonly FitTrack[] }) => (
  <tr aria-hidden data-tracks="">
    {tracks.flatMap(({ id, width, beside }) => [
      <td key={id} className="p-0">
        <Strut of={width} />
      </td>,
      ...(beside > 0
        ? [
            <td key={`${id}:change`} className="p-0">
              <Strut of={beside} />
            </td>,
          ]
        : []),
    ])}
  </tr>
);
/** Once measured, a cell takes what its column has and asks for nothing. */
export const MEASURED = "w-max [&_tr:not([data-tracks])>*]:max-w-0";

/** The arrow of the order: where the rows go. */
export const Arrow = ({ up, className }: { up: boolean; className: string }) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 10 10"
    className={`size-2.5 shrink-0 fill-none stroke-current stroke-(length:--mx-stroke-icon) ${className}`}
  >
    <path
      d={up ? "M5 8.5V1.5M2 4.5l3-3 3 3" : "M5 1.5v7M2 5.5l3 3 3-3"}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** What touching a row does to the page, drawn over its initials: it filters, or it lets go. */
export const TouchSign = ({ on, className }: { on: boolean; className: string }) => (
  <span
    aria-hidden="true"
    data-touch-sign=""
    className={`items-center justify-center group-hover/row:flex group-has-focus-visible/row:flex ${on ? "flex" : "hidden"} ${className}`}
  >
    <svg
      aria-hidden="true"
      viewBox="0 0 12 12"
      className="size-3 fill-none stroke-current stroke-(length:--mx-stroke-icon)"
    >
      <path
        d={on ? "M3 3l6 6M9 3l-6 6" : "M1.5 3h9M3.5 6h5M5 9h2"}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  </span>
);

/** What is written over the changes of a column: what they are in. */
export function useSigns() {
  const t = useTranslations("widgets.table");
  return (col: TableColumn): string =>
    col.moved === null || col.moved.unit === "percent"
      ? "%"
      : col.moved.unit === "points"
        ? t("points")
        : t("difference");
}

/** A change beside its figure: with its color, and with words for whoever does not see it. */
export function ChangeText({
  written,
  col,
  context,
  unit = false,
}: {
  written: Written;
  col: TableColumn;
  context: CellContext;
  /** It goes alone: nothing else says that it is in points. */
  unit?: boolean;
}) {
  const { texts } = context;
  const { change, text } = written;
  if (change === null) {
    return <Missing text={texts.delta.missing} />;
  }
  const judged = col.change === null || col.change === col.moved;
  const tone = toneOf(change, context.pending && judged ? "neither" : col.own.goodWhen);
  const moved = col.change ?? col.moved;
  return (
    <span data-change={tone} className={TONE_COLOR[tone]}>
      <span className="sr-only">
        {`${texts.delta[change > 0 ? "up" : change < 0 ? "down" : "flat"]} `}
      </span>
      {unit && moved?.unit === "points" ? texts.points(text) : text}
      {tone === "even" ? null : (
        <span className="sr-only">{` ${texts.tones[tone === "better" ? "good" : "bad"]}`}</span>
      )}
    </span>
  );
}

/** Rows that are not drawn: a box `count` rows high, measured with the height of a row. */
export function Gap({ count, span }: { count: number; span: number }) {
  if (count <= 0) return null;
  return (
    <tr aria-hidden data-spacer={count}>
      <td colSpan={span} className="p-0">
        <svg viewBox={`0 0 1 ${count}`} className="block w-(--mx-table-row-height)" />
      </td>
    </tr>
  );
}

export const isMissing = (value: unknown) => value === null || value === undefined;

const Missing = ({ text }: { text: string }) => (
  <span className="text-muted-foreground">
    <span aria-hidden="true">–</span>
    <span className="sr-only">{text}</span>
  </span>
);

/** What a cell that is not a name nor a change has. */
export function CompactContent({
  col,
  row,
  index,
  context,
}: {
  col: TableColumn;
  row: readonly unknown[];
  index: number;
  context: CellContext;
}): ReactNode {
  const value = row[col.at];
  const own = <Value col={col} value={value} judged={row[col.toneAt]} texts={context.texts} />;
  switch (col.own.display) {
    case "auto":
    case "plain":
      // A figure that is missing is a dash: the words would take the room of a figure.
      return col.figure && isMissing(value) ? <Missing text={col.write(value)} /> : own;
    case "tile":
    case "avatar":
    case "glyph":
    case "square":
      return (
        <span className="inline-flex max-w-full items-center gap-1.5 align-middle">
          <NameDrawing col={col} value={value} />
          <span className="min-w-0 truncate">{own}</span>
        </span>
      );
    default:
      return <Drawn col={col} row={row} index={index} context={context} />;
  }
}

/** What a total says in a column, in the one or two cells of it. */
export function SumCells({
  at,
  left,
  right,
  beside,
  align,
  quiet,
  figure,
  change,
}: {
  at: number;
  left: string;
  right: string;
  beside: boolean;
  align: string;
  quiet: boolean;
  figure: ReactNode;
  change: ReactNode;
}) {
  const edge = "border-border-strong";
  const line = `in-[thead]:border-b-(length:--mx-border-thin) in-[tbody]:border-b-(length:--mx-border-thin) in-[tfoot]:border-t-(length:--mx-border-thin) ${edge} in-[tbody]:border-border/60`;
  const cell = `h-(--mx-table-row-height) py-0 whitespace-nowrap ${line}`;
  return (
    <>
      <td data-at={at} className={`${cell} ${left} ${beside ? "pr-0" : right} ${align}`}>
        {figure}
      </td>
      {beside ? (
        <td
          data-at={at}
          className={`${cell} text-right text-caption ${right} ${quiet ? "font-regular" : "font-emphasis"}`}
        >
          {change}
        </td>
      ) : null}
    </>
  );
}

/** The width somebody chose, until the table is measured: then it is that of the column (`fit.ts`). */
const ASKED: Readonly<Record<Width, { readonly words: string; readonly figures: string } | null>> =
  {
    auto: null,
    narrow: { words: "inline-block min-w-24", figures: "inline-block min-w-16" },
    medium: { words: "inline-block min-w-44", figures: "inline-block min-w-32" },
    wide: { words: "inline-block min-w-80", figures: "inline-block min-w-52" },
  };

/**
 * The name over some columns. While they go by under the fixed one it stays beside it: what carries it
 * starts as far back as the fixed column is wide, so that staying at the edge is staying there.
 */
export function GroupName({
  name,
  stays,
}: {
  name: string;
  /** How wide is what stays at its left, and its own columns; `null`: it goes with them. */
  stays: { readonly behind: number; readonly own: number } | null;
}) {
  if (stays === null) return <span className={`block ${LINE}`}>{name}</span>;
  return (
    <span className={`flex justify-end ${LINE}`}>
      <span className="block shrink-0">
        <Strut of={stays.behind + stays.own} />
        <span className="sticky left-0 inline-flex">
          <Strut of={stays.behind} />
          {name}
        </span>
      </span>
    </span>
  );
}

/** The name of a column, in the one or two lines it goes in. */
export function HeadWords({
  col,
  lines,
  known,
}: {
  col: TableColumn;
  lines: readonly string[];
  /** The table is measured, and its columns have their width. */
  known: boolean;
}) {
  if (lines.length > 1) {
    return (
      <span className="inline-block">
        <span className="block">{lines[0]} </span>
        <span className="block">{lines[1]}</span>
      </span>
    );
  }
  const asked = known ? null : ASKED[col.own.width];
  return (
    <span
      className={`${col.figure ? "" : "inline-block max-w-full truncate align-bottom"} ${
        asked?.[col.figure ? "figures" : "words"] ?? ""
      }`}
    >
      {lines[0]}
    </span>
  );
}

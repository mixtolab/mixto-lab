/**
 * How the room of a compact table is split (ADR 0450). Widths come from what is written: nothing is
 * given a width because of its place. When not everything fits, what gives way goes in this order:
 * the names of the columns break in two lines, the air between them closes, and the names of the
 * rows yield while nine in ten are still whole. A figure is never cut, and the letter never drops.
 *
 * It is only arithmetic, in pixels of a page with a 16 px letter: who draws brings the widths.
 */

/** The air at a side of a cell: each one is a step of the theme. */
export type Air = 4 | 5 | 6 | 7 | 8 | 10 | 12 | 14 | 18 | 20;
/** Or that of the card, where its title starts. */
export type Side = Air | "card";

export interface FitColumn {
  readonly id: string;
  /** What is a figure keeps together with the others, and takes the room that is left. */
  readonly figure: boolean;
  readonly label: string;
  /** What is written over it and the ones beside it; empty, nothing. */
  readonly group: string;
  /** The widest of what its cells say. */
  readonly widest: number;
  /** The widest change that goes beside each figure, with the name of its column; 0 without one. */
  readonly beside: number;
  /** Of a name: the width where nine in ten are whole. */
  readonly most: number;
  /** What goes before each name: its initials, its box to choose it. */
  readonly before: number;
  /** The width somebody chose: that of a text, and the least of a figure. */
  readonly asked: number | null;
}

export interface FitTrack {
  readonly id: string;
  /** The width of the cell of the figure or the text, with its air. */
  readonly width: number;
  /** That of the change beside it, with its air; 0 without one. */
  readonly beside: number;
  readonly left: Side;
  readonly right: Side;
  /** The name of the column, in the lines it takes. */
  readonly head: readonly [string] | readonly [string, string];
  /** What its cells have to write in, without the air. */
  readonly room: number;
  /** What may be written beside the figure without touching it. */
  readonly besideRoom: number;
}

export interface Fit {
  /** The rows give their names two lines. */
  readonly narrow: boolean;
  /** Not even the changes fit: only the figures are seen. */
  readonly tiny: boolean;
  /** The air between columns is closed. */
  readonly tight: boolean;
  /** Some name of a column takes two lines. */
  readonly split: boolean;
  /** How wide the table is: wider than its box if not everything fits. */
  readonly total: number;
  readonly tracks: readonly FitTrack[];
}

/** Under this width the names of the rows take two lines. It is `cellBreakpointScale.lg`. */
const NARROW = 448;
const TINY = 260;
/** From this width there is room to keep the columns as they were ordered. */
const WIDE = 620;
/** Closing the air is worth it if with that everything fits, give or take this. */
const ALMOST = 48;
/** The arrow of the order, beside the name of a column of texts. */
const ARROW = 13;
/** The least of a name that is still read. */
const LEAST_NAME = 92;
/** The least between a figure and what goes beside it. */
const LEAST_GAP = 6;
/** What each column may give of its own air for the last one to be whole. */
const SPARE_AIR = 2;

/**
 * The columns as they are seen with that width. On a narrow table the figures go beside the name and
 * the texts go last: whoever looks at it came for the figures. What is in a group stays in it.
 */
export function inOrder<
  Column extends { readonly figure: boolean; readonly group: string; readonly id: string },
>(columns: readonly Column[], width: number): readonly Column[] {
  const [first, ...rest] = columns;
  if (!first || width >= WIDE) return columns;
  const stays = ({ figure, group }: Column) => figure || group !== "";
  return [first, ...rest.filter(stays), ...rest.filter((one) => !stays(one))];
}

/** A name in two lines, broken where the longest of both is shortest. */
export function inTwo(label: string, widthOf: (text: string) => number): readonly string[] {
  const words = label.split(" ");
  let best: readonly string[] = [label];
  let width = widthOf(label);
  for (let at = 1; at < words.length; at += 1) {
    const lines = [words.slice(0, at).join(" "), words.slice(at).join(" ")];
    const wide = Math.max(...lines.map(widthOf));
    if (wide < width) [best, width] = [lines, wide];
  }
  return best;
}

interface Laid {
  id: string;
  figure: boolean;
  left: Side;
  right: Side;
  /** What is written in it, without its air. */
  room: number;
  beside: number;
  /** As wide as it would like to be. */
  wanted: number;
  head: readonly string[];
}

export function fitColumns({
  width,
  columns,
  card,
  widthOf,
}: {
  readonly width: number;
  /** Already in the order they are seen (`inOrder`). */
  readonly columns: readonly FitColumn[];
  /** The air of the card, in pixels. */
  readonly card: number;
  /** How wide is the name of a column. */
  readonly widthOf: (text: string) => number;
}): Fit {
  const narrow = width < NARROW;
  const tiny = width < TINY;
  const last = columns.length - 1;
  const px = (side: Side) => (side === "card" ? card : side);
  const sum = (laid: readonly Laid[]) =>
    laid.reduce((all, one) => all + px(one.left) + one.room + one.beside + px(one.right), 0);

  /** The widest the name of the rows may be before knowing what is left. */
  const nameCap = (name: FitColumn, split: boolean): number => {
    if (tiny) return width / 2;
    if (narrow) return Math.min(132, width * 0.36);
    if (!split) return Math.min(300, Math.max(140, width * 0.3));
    const whole = width < WIDE ? Math.min(width * 0.34, name.most + name.before) : 0;
    return Math.min(240, Math.max(140, width * 0.22, whole));
  };

  const lay = (split: boolean, tight: boolean): Laid[] => {
    const side: Air = narrow ? 5 : tight ? 4 : 7;
    const close = narrow || tight;
    const apart: Air = tiny ? 8 : tight ? 10 : narrow ? 12 : split ? 18 : 20;
    return columns.map((col, at) => {
      const before = columns[at - 1];
      const edges: Side = close && card > 12 ? 12 : "card";
      const starts = before !== undefined && col.group !== before.group && col.group !== "";
      const left: Side =
        at === 0
          ? edges
          : starts
            ? apart
            : at === 1 && col.figure
              ? tight
                ? 8
                : 12
              : // A text is not stuck to the figure on its left.
                !col.figure && before?.figure
                ? 14
                : side;
      const right: Side = at === last ? edges : at === 0 ? (close ? 6 : 10) : side;
      const breaks = split && at > 0 && widthOf(col.label) > col.widest;
      const head = breaks ? inTwo(col.label, widthOf) : [col.label];
      const named = Math.max(...head.map(widthOf));
      const shape = { id: col.id, figure: col.figure, left, right, head };
      if (col.figure) {
        const room = Math.ceil(Math.max(col.widest, named, col.asked ?? 0)) + 1;
        const beside = col.beside > 0 && !tiny ? Math.ceil(col.beside) + (tight ? 7 : 10) : 0;
        return { ...shape, room, beside, wanted: room };
      }
      const whole = Math.ceil((col.asked ?? Math.max(col.widest + 2, named + ARROW)) + col.before);
      const cap = at === 0 ? nameCap(col, split) : 190;
      const room =
        col.asked === null
          ? Math.ceil(Math.min(whole, cap))
          : Math.ceil(Math.min(whole, width * 0.6));
      return {
        ...shape,
        room,
        beside: 0,
        wanted: col.asked === null ? Math.min(300, whole) : room,
      };
    });
  };

  let tight = false;
  let laid = lay(false, false);
  if (sum(laid) > width) {
    laid = lay(true, false);
    if (sum(laid) > width && !narrow) {
      const closer = lay(true, true);
      if (width < WIDE || sum(closer) <= width + ALMOST) {
        tight = true;
        laid = closer;
      }
    }
  }

  const [name, ...others] = laid;
  const given = columns[0];
  if (name && given && !name.figure && !tiny) {
    const left = width - sum(laid);
    const least =
      narrow || given.asked !== null
        ? name.room
        : Math.min(name.room, given.before + Math.max(LEAST_NAME, given.most));
    if (left > 0) {
      name.room += narrow ? 0 : Math.max(0, Math.min(left, name.wanted - name.room));
    } else if (-left <= name.room - least + SPARE_AIR * others.length) {
      // It gives way only if with that everything fits: if not, it would be cut for nothing.
      name.room += Math.max(left, least - name.room);
    }
  }
  const figures = laid.filter(({ figure }) => figure);
  const taking = figures.length > 0 ? figures : laid.slice(-1);
  const left = Math.floor(width - sum(laid));
  if (left > 0) {
    taking.forEach((one, at) => {
      one.room += Math.floor(left / taking.length) + (at < left % taking.length ? 1 : 0);
    });
  }
  // For a few pixels the last column is not left cut: the air of the others gives them.
  let over = Math.ceil(sum(laid) - width);
  const yielded = new Map<Laid, number>();
  if (over > 0 && over <= SPARE_AIR * others.length) {
    for (let at = 0; over > 0; at += 1) {
      const one = others[at % others.length];
      if (!one) break;
      yielded.set(one, (yielded.get(one) ?? 0) + 1);
      over -= 1;
    }
  }
  // So narrow that only one figure fits, the name leaves it its whole place.
  const second = laid[1];
  if (tiny && name && second) {
    const rest = width - sum([name, second]) + name.room - 1;
    name.room = Math.max(56, Math.min(name.room, Math.floor(rest)));
  }

  const tracks = laid.map((one): FitTrack => {
    const [line = "", under] = one.head;
    const width =
      px(one.left) + one.room + (one.beside > 0 ? 0 : px(one.right)) - (yielded.get(one) ?? 0);
    return {
      id: one.id,
      width,
      beside: one.beside > 0 ? one.beside + px(one.right) : 0,
      left: one.left,
      right: one.right,
      head: under === undefined ? [line] : [line, under],
      room: one.room,
      besideRoom: Math.max(0, one.beside - LEAST_GAP),
    };
  });
  return {
    narrow,
    tiny,
    tight,
    split: laid.some(({ head }) => head.length > 1),
    total: Math.max(
      width,
      tracks.reduce((all, one) => all + one.width + one.beside, 0),
    ),
    tracks,
  };
}

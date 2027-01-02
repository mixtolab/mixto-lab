/**
 * How a single bar takes its room, with the list of its parts under it. With height for both, the bar
 * says the names and the list all the figures. In a low cell each stretch says its own figures, and
 * the list is only of those that do not fit in theirs: nothing is said twice nor left unsaid.
 */
import { linesOf, needs, type Planned, widthOf } from "@mixto/widgets-kit/parts/columns";
import { arrange, type Order, type Part, type Reading } from "@mixto/widgets-kit/parts/reading";
import type { Room } from "@mixto/widgets-kit/parts/room";
import { CUT, HEAD, lowest, type RowSize, rowFor } from "@mixto/widgets-kit/parts/rows";
import type { Sayer } from "@mixto/widgets-kit/parts/say";
import { AIRS, type Air } from "@mixto/widgets-kit/parts/table";
import { heightFor, type Sized } from "./heights";
import { type Inside, insideOf, NOTHING_INSIDE } from "./inside";
import type { PercentBarsOptions, Thickness } from "./options";
import { type Stretch, stripOf } from "./strip";

/** In the space unit: how tall it is when its names go inside, and with figures in two or three lines. */
const TALL: Readonly<Record<Thickness, readonly [number, number, number]>> = {
  thin: [6, 11, 15],
  medium: [8, 12, 16],
  thick: [11, 14, 18],
};
/** What it takes when there is no room for more: with the names inside, and without them. */
const LOW = [6, 4] as const;
/** In the space unit: between the whole, the bar and its list, and between two lists. */
const GAP = { under: 1.5, lists: 1 } as const;
/** And the sides of a list beside another one: what goes before it, and inside of it. */
const SIDES = { before: 2, start: 1.5 } as const;
/** The least a list takes beside another one. */
const LIST = 72;
export const MOST_LISTS = 3;
const MARK = 8.5;
const DOT = 4;
/** In the space unit: a name that needs more than this in two lines is cut. */
const LONG_NAME = 50;
/** Without a list: more would be lines and not parts. */
const ALONE = 12;

export interface OneLayout {
  /** The whole goes over the bar, and not in the line of the title. */
  readonly over: boolean;
  /** `null`: its parts do not add up, and there is no bar to draw. */
  readonly bar: Sized | null;
  readonly strip: readonly Stretch[];
  readonly inside: ReadonlyMap<string, Inside>;
  readonly shown: readonly Part[];
  readonly hidden: readonly Part[];
  /** What goes in each list, side by side. */
  readonly lists: readonly (readonly Part[])[];
  readonly columns: readonly Planned[];
  readonly row: RowSize;
  readonly headed: boolean;
  /** What goes between two columns of a list with room to spare. */
  readonly air: Air;
  readonly scrolls: boolean;
}

export interface OneAsked {
  readonly reading: Reading;
  readonly chosen: PercentBarsOptions;
  readonly say: Sayer;
  readonly room: Room;
  readonly unit: number;
  readonly choices: readonly (readonly Planned[])[];
  readonly order: Order;
  readonly open: boolean;
}

/** A way of sharing the room. */
interface Way {
  readonly over: boolean;
  readonly tall: number;
  /** Each stretch says its figures. */
  readonly figures: boolean;
  /** Only the ones that do not say them go in the list. */
  readonly missing: boolean;
  readonly headed: boolean;
  readonly limit: number;
}

export function layoutOne(asked: OneAsked): OneLayout {
  const { reading, chosen, say, room, unit, choices, order, open } = asked;
  const { width, height, inset, letters } = room;
  const { parts, rest, gone, below, adds, compares } = reading;
  const text = width - 2 * inset;
  const row = lowest(chosen.rows);
  const rowHeight = row.units * unit;
  const mark = chosen.mark === "none" || !adds ? 0 : chosen.mark === "dot" ? DOT : MARK;
  const look = {
    moves: chosen.says === "change" && compares,
    halves: parts.length > 1 && (chosen.says === "half" || (chosen.says === "change" && !compares)),
  };
  const all = parts.length + (rest ? 1 : 0) + (gone ? 1 : 0);
  const totalTall = letters.display.line + GAP.under * unit;
  const cut = below.length === 0 ? 0 : CUT.units * unit + below.length * rowHeight;

  const made = (way: Way) => {
    const { over, tall, figures, missing, headed, limit } = way;
    const { shown, hidden } = arrange(reading, { limit, order, nameOf: say.name });
    const bar = adds ? heightFor(tall) : null;
    const strip = bar
      ? stripOf(reading, shown, { ...look, width: text, height: bar.units * unit })
      : [];
    const insides = (columns: readonly Planned[]) =>
      new Map(
        strip.map(({ part, from, to }) => [
          part.key,
          chosen.writes === "none" || bar === null
            ? NOTHING_INSIDE
            : insideOf(part, to - from, bar.units * unit, { say, letters, columns, figures }),
        ]),
      );
    const free = height - (over ? totalTall : 0) - (bar ? bar.units * unit : 0);
    const head = headed ? HEAD.units * unit : 0;
    const listed = (columns: readonly Planned[]) => {
      const inside = insides(columns);
      const lines =
        !chosen.showList && adds
          ? []
          : missing
            ? shown.filter(({ key }) => !inside.get(key)?.tells)
            : shown;
      const names = [...lines, ...below].map(say.name);
      const longest = (count: 1 | 2) =>
        Math.max(0, ...names.map((name) => needs(name, count, letters.row)));
      const taken = mark * unit + widthOf(columns, unit);
      const sides = (SIDES.start + GAP.lists) * unit + inset;
      const beside = width - (SIDES.before - GAP.lists) * unit;
      const most = Math.min(
        MOST_LISTS,
        Math.floor(beside / (Math.max(taken + longest(1), LIST * unit) + sides)),
      );
      // Few lines are not split into uneven lists: each one has its own, or they all go in one.
      const count =
        lines.length <= most ? Math.max(1, lines.length) : lines.length < 4 ? 1 : Math.max(1, most);
      const wide = (count === 1 ? text : beside / count - sides) - taken;
      const two = names.filter((name) => linesOf(name, wide, letters.row) === 2).length;
      const whole = longest(1) <= wide;
      const fitsName = Math.min(LONG_NAME * unit, longest(2)) <= wide;
      const more = two * Math.max(0, 2 * letters.row.line + unit - rowHeight);
      const perList = Math.ceil(lines.length / count);
      const needed =
        lines.length === 0 && cut === 0
          ? 0
          : GAP.under * unit + head + perList * rowHeight + more + cut;
      // A list only of what the bar does not say: when it is most of it, it is better to say it all.
      const isShort = !missing || chosen.lists === "missing" || 2 * lines.length <= shown.length;
      const spare = (wide - longest(1)) / (columns.length + 1);
      const [usual] = AIRS;
      const { air } = AIRS.findLast(({ units }) => (units - usual.units) * unit <= spare) ?? usual;
      const fits = isShort && needed <= free;
      return { columns, inside, lines, count, perList, more, air, fits, whole, fitsName };
    };
    /** With the figure of how it changed or, with nothing to compare, its share. */
    const tells = ({ key }: Planned) => key === (compares ? "change" : "share");
    const telling = choices.filter((columns) => columns.some(tells) || !choices[0]?.some(tells));
    const ways = telling.map(listed);
    const found =
      ways.find((one) => one.whole && one.fits) ??
      ways.find((one) => one.fitsName && one.fits) ??
      choices.map(listed).find((one) => one.fitsName && one.fits);
    const taken = found ?? ways.at(-1) ?? listed(choices.at(-1) ?? []);
    return {
      ...taken,
      way,
      fits: found !== undefined,
      over,
      bar,
      strip,
      shown,
      hidden,
      head,
      headed,
      free,
    };
  };

  const [alone, two, three] = TALL[chosen.thickness];
  const figured = chosen.writes === "auto" || chosen.writes === "all";
  const wantsAll = chosen.lists !== "missing" || !figured;
  const wantsMissing = chosen.lists !== "all" && figured;
  const withAll = chosen.writes === "all" ? three : alone;
  const inAll = { figures: chosen.writes === "all", missing: false };
  const inMissing = { figures: true, missing: true, headed: false };
  const [named, bare] = LOW.map((low) => Math.min(low, alone)) as [number, number];
  /** From the one that says the most to the one that takes the least. */
  const waysOf = (limit: number): readonly Way[] => {
    if (!chosen.showList && adds) {
      const tall = Math.max(alone, Math.min(three, Math.floor(height / unit)));
      const own = { figures: figured, missing: true, headed: false, limit };
      return [
        ...(chosen.showTotal ? [{ ...own, over: true, tall: three }] : []),
        { ...own, over: false, tall },
      ];
    }
    return [
      ...(wantsAll
        ? [
            ...(chosen.showTotal
              ? [{ ...inAll, over: true, tall: withAll, headed: true, limit }]
              : []),
            { ...inAll, over: false, tall: withAll, headed: true, limit },
          ]
        : []),
      ...(wantsMissing
        ? [
            ...(wantsAll || !chosen.showTotal
              ? []
              : [{ ...inMissing, over: true, tall: three, limit }]),
            { ...inMissing, over: false, tall: three, limit },
            { ...inMissing, over: false, tall: two, limit },
          ]
        : []),
      ...(wantsAll
        ? [
            { ...inAll, over: false, tall: named, headed: true, limit },
            { ...inAll, over: false, tall: named, headed: false, limit },
            { ...inAll, over: false, tall: bare, headed: false, limit },
          ]
        : []),
    ];
  };
  const tryWith = (limit: number) => {
    const ways = waysOf(limit);
    let last: ReturnType<typeof made> | null = null;
    for (const way of ways) {
      last = made(way);
      if (last.fits) return last;
    }
    return last;
  };
  const most = chosen.showList || !adds ? all : Math.min(all, ALONE);
  const start = open ? Number.POSITIVE_INFINITY : (chosen.maxParts ?? most);
  let found = tryWith(start);
  if (!open && chosen.maxParts === null) {
    for (let limit = Math.min(start, all) - 1; limit > 1 && !found?.fits; limit -= 1) {
      found = tryWith(limit);
    }
  }
  // Nothing fits: the whole list is there, and it is scrolled.
  const fitted =
    found?.fits && found
      ? found
      : made({ ...inAll, over: false, tall: named, headed: height > 24 * unit, limit: start });
  const lines = Math.max(1, fitted.perList);
  const left = fitted.free - GAP.under * unit - fitted.head - fitted.more - cut;
  const size = rowFor(chosen.rows, lines, left, unit);
  // What its lines do not need goes to the bar, up to the tallest one.
  const spare = left / unit - lines * size.units;
  const taller = Math.min(three, fitted.way.tall + spare);
  const grown =
    fitted.fits && !fitted.way.missing && taller > fitted.way.tall
      ? made({ ...fitted.way, tall: taller })
      : fitted;
  const last = grown.fits && grown.perList === fitted.perList ? grown : fitted;
  return {
    over: last.over,
    bar: last.bar,
    strip: last.strip,
    inside: last.inside,
    shown: last.shown,
    hidden: last.hidden,
    lists: Array.from({ length: last.count }, (_, at) =>
      last.lines.slice(at * last.perList, (at + 1) * last.perList),
    ).filter((list, at) => at === 0 || list.length > 0),
    columns: last.columns,
    row: size,
    headed: last.headed,
    air: last.air,
    scrolls: !last.fits,
  };
}

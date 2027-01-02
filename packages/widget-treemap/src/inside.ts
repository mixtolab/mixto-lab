/** What is written in a rectangle: what it is called, whole, and as many of its figures as fit. */
import type { Words } from "@mixto/widgets-kit/parts/ink";
import { cutTo, inLines } from "@mixto/widgets-kit/parts/lines";
import type { Letter, Room } from "@mixto/widgets-kit/parts/room";
import type { Written } from "@mixto/widgets-kit/parts/say";

export type { Written };

/** In pixels: before what is written and over it, less where there is little, and between two figures. */
const PAD = 8;
const TIGHT = 5;
const NARROW = 64;
const TOP = 4;
const LOW = 26;
const BETWEEN = 7;
/** A name takes as many lines as these, and it is cut only where this much of it is read. */
const MOST_LINES = 3;
const LEAST_CUT = 72;
/** One or two letters on their own are not a line: they are a name that did not fit. */
const LEAST_LINE = 3;
/** What of its size a letter takes over its middle and under it, and how far it stays from where two colors meet. */
const BODY = 0.42;
const CLEAR = 1.5;

interface Sides {
  readonly width: number;
  readonly height: number;
}
/** Where a color starts under another one: nothing is written over where they meet. */
interface Tiled extends Sides {
  readonly edge: number;
}

interface Named {
  readonly lines: readonly string[];
  readonly letter: Words["letter"];
  readonly size: Letter;
  /** The middle of its first line. */
  readonly y: number;
}

const padOf = ({ width }: Sides) => (width < NARROW ? TIGHT : PAD);
const topOf = ({ height }: Sides) => (height < LOW ? TOP / 2 : TOP);

/** Some lines from `from`, or under where the colors meet when they do not fit over it. */
function placed(from: number, count: number, size: Letter, box: Tiled, bottom: number) {
  const body = BODY * size.size;
  const crosses = (y: number) => {
    const [first, last] = [y - body, y + (count - 1) * size.line + body];
    return box.edge < box.height && first < box.edge + CLEAR && last > box.edge - CLEAR;
  };
  const ends = (y: number) => y + (count - 1) * size.line + body <= bottom;
  const y = from + size.line / 2;
  if (!crosses(y)) return ends(y) ? y : null;
  const under = box.edge + CLEAR + size.line / 2;
  return ends(under) ? under : null;
}

/** What it is called in the room it has; `null`, nobody would read it. */
export function nameIn(name: string, box: Tiled, { row, caption }: Room["letters"]): Named | null {
  const width = box.width - 2 * padOf(box);
  const top = topOf(box);
  const usual = { letter: "name", size: row } as const;
  const small = { letter: "small", size: caption } as const;
  const written = ({ letter, size }: typeof usual | typeof small, lines: readonly string[]) => {
    const y = placed(top, lines.length, size, box, box.height - top);
    return y === null ? null : { letter, size, lines, y };
  };
  const isWhole = (lines: readonly string[]) =>
    lines.every((line) => line !== "" && !line.endsWith("…")) &&
    (lines.length === 1 || lines.every((line) => line.length >= LEAST_LINE));
  // In one line with a smaller letter before than in some with the usual one.
  for (const most of [1, MOST_LINES]) {
    for (const way of [usual, small]) {
      const lines = inLines(name, width, way.size, most);
      const found = isWhole(lines) ? written(way, lines) : null;
      if (found) return found;
    }
  }
  if (width < LEAST_CUT) return null;
  for (let most = MOST_LINES; most > 0; most -= 1) {
    const found = written(small, inLines(name, width, caption, most));
    if (found) return found;
  }
  return null;
}

/** Its name, and under it or after it as many of its figures as fit whole. */
export function insideOf(
  name: string,
  figures: readonly Written[],
  box: Tiled,
  letters: Room["letters"],
): readonly Words[] {
  const named = nameIn(name, box, letters);
  if (!named) return [];
  const { small, caption } = letters;
  const pad = padOf(box);
  const right = box.width - pad;
  const bottom = box.height - topOf(box) / 2;
  const words: Words[] = named.lines.map((text, at) => ({
    text,
    x: pad,
    y: named.y + at * named.size.line,
    letter: named.letter,
    tone: "plain",
  }));
  const sized = figures.map(({ text, tone }, at) => {
    const [letter, size] = at === 0 ? (["figure", small] as const) : (["small", caption] as const);
    return { text, tone, letter, width: size.widthOf(text) };
  });
  const after = named.y + (named.lines.length - 0.5) * named.size.line;
  let y = placed(after, 1, small, box, bottom);
  let x = pad;
  // Without a line for them they go after the name, if it took a single one.
  const beside = y === null && named.lines.length === 1;
  if (beside) {
    y = named.y;
    x += named.size.widthOf(named.lines[0] ?? "") + BETWEEN;
  }
  for (const { text, tone, letter, width } of sized) {
    if (x + width > right) {
      if (beside || x === pad || pad + width > right || y === null) break;
      y = placed(y + small.line / 2, 1, caption, box, bottom);
      x = pad;
    }
    if (y === null) break;
    words.push({ text, x, y, letter, tone });
    x += width + BETWEEN;
  }
  return words;
}

/** The line over some of them: what they are called, cut if it has to be, and what fits after it. */
export function titleIn(
  name: string,
  figures: readonly Written[],
  width: number,
  before: number,
  { small, caption }: Room["letters"],
): readonly Words[] {
  const isWhole = small.widthOf(name) <= width - before;
  const size = isWhole ? small : caption;
  const cut = cutTo(name, width - before, size);
  if (cut === "") return [];
  const y = small.line / 2;
  const words: Words[] = [
    { text: cut, x: before, y, letter: isWhole ? "figure" : "small", tone: "plain" },
  ];
  let x = before + size.widthOf(cut) + BETWEEN;
  for (const { text, tone } of figures) {
    const own = caption.widthOf(text);
    if (x + own > width) break;
    words.push({ text, x, y, letter: "small", tone });
    x += own + BETWEEN;
  }
  return words;
}

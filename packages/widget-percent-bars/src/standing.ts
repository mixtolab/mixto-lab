/** Where each bar that stands goes, and how its name and its share are written in its width. */
import { inLines } from "@mixto/widgets-kit/parts/lines";
import type { Room } from "@mixto/widgets-kit/parts/room";
import type { Cell } from "./crossing";
import type { Thickness } from "./options";
import type { BarsSayer } from "./say-several";

/** How much of its place a bar leaves to the air, and the most it is, in pixels. */
const APART: Readonly<Record<Thickness, number>> = { thin: 0.45, medium: 0.18, thick: 0.06 };
const MOST_APART = 28;
/** In pixels: between the bars and their names, and between two names. */
const UNDER = 2;
const BETWEEN = 8;
/** Before what is said of the line of everything, and the most of the width that it takes. */
const BEFORE_TAG = 6;
const TAG_SHARE = 0.2;

/** How the shares are written inside the bars, all of them the same way. */
export interface Inscribed {
  readonly letter: "small" | "caption";
  readonly text: (cell: Cell | undefined) => string;
}

export interface Standing {
  /** What each bar has for itself, how thick it is and where the first one starts. */
  readonly each: number;
  readonly thick: number;
  readonly plot: number;
  /** Where the bars rest, and what their names take under them. */
  readonly floor: number;
  readonly names: readonly (readonly string[])[];
  readonly inscribed: Inscribed | null;
  /** What is said of everything, at the end of its line. */
  readonly tag: readonly string[] | null;
}

export function standingOf({
  names,
  dated,
  shares,
  says,
  total,
  lined,
  width,
  height,
  thickness,
  letters,
}: {
  names: readonly string[];
  /** One date says which ones are beside it: not all of them need to be written. */
  dated: boolean;
  /** The shares that are written, if any. */
  shares: readonly (Cell | undefined)[];
  says: Pick<BarsSayer, "share" | "round" | "whole">;
  /** What is said of the line: what everything is called and, if nobody else says it, its share. */
  total: readonly string[];
  lined: boolean;
  width: number;
  height: number;
  thickness: Thickness;
  letters: Room["letters"];
}): Standing {
  const { caption, small } = letters;
  const gutter = lined ? Math.max(...total.map(caption.widthOf)) + BEFORE_TAG : 0;
  const tagged = gutter > 0 && gutter <= TAG_SHARE * width;
  const plot = tagged ? width - gutter : width;
  const count = Math.max(1, names.length);
  const each = plot / count;
  const thick = each - Math.min(MOST_APART, each * APART[thickness]);
  const widest = Math.max(1, ...names.map(caption.widthOf));
  // The last one is always said, and the others every so many.
  // It does not go out of the drawing either: it is moved, and the one before it has to make room.
  const moved = Math.max(0, (widest - each) / 2);
  const every = dated ? Math.max(1, Math.ceil((widest + BETWEEN + moved) / each)) : 1;
  const written = names.map((name, at) =>
    (count - 1 - at) % every !== 0 ? [] : dated ? [name] : inLines(name, each - UNDER, caption),
  );
  const lines = Math.max(1, ...written.map(({ length }) => length));
  const ways: readonly Inscribed[] = [
    { letter: "small", text: says.share },
    { letter: "caption", text: says.share },
    { letter: "caption", text: says.round },
  ];
  const fits = ({ letter, text }: Inscribed) =>
    shares.every((cell) => letters[letter].widthOf(text(cell)) + UNDER <= thick);
  return {
    each,
    thick,
    plot,
    floor: Math.max(small.line, height - lines * caption.line - UNDER),
    names: written,
    inscribed: shares.length === 0 ? null : (ways.find(fits) ?? null),
    tag: tagged ? total : null,
  };
}

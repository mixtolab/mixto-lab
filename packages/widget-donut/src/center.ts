/** What fits in the middle of the hoop, and how large. */
import type { Letter, LetterName, Room } from "@mixto/widgets-kit/parts/room";

/** What the figure can be written with, from the largest. */
const FIGURES: readonly LetterName[] = ["display", "title", "heading", "subtitle", "small"];
/** More than twice what goes around it, a figure would shout. */
const LARGEST = 2;
const AIR = 6;

export interface Center {
  readonly letter: LetterName;
  readonly label: boolean;
  readonly foot: boolean;
}

interface Line {
  readonly width: number;
  readonly height: number;
}

/** Whether some lines, one under another, stay inside the hole. */
function isInside(lines: readonly Line[], hole: number, half: boolean): boolean {
  const tall = lines.reduce((sum, { height }) => sum + height, 0);
  // In half a hoop they rest on its base; in a whole one they go around its middle.
  let top = half ? tall : tall / 2;
  return lines.every(({ width, height }) => {
    const farthest = Math.max(Math.abs(top), half ? 0 : Math.abs(top - height));
    top -= height;
    const chord = 2 * Math.sqrt(Math.max(0, (hole - AIR) ** 2 - farthest ** 2));
    return width <= chord;
  });
}

/** `null`, not even the figure alone fits: it is said somewhere else. */
export function centerOf(
  { label, figure, foot }: { label: string; figure: string; foot: string },
  hole: number,
  half: boolean,
  letters: Room["letters"],
): Center | null {
  const small = (text: string): readonly Line[] =>
    text === "" ? [] : [{ width: letters.caption.widthOf(text), height: letters.caption.line }];
  const ways = [
    { label: true, foot: true },
    { label: false, foot: true },
    { label: true, foot: false },
    { label: false, foot: false },
  ];
  const sized = FIGURES.filter((name) => letters[name].size <= LARGEST * letters.row.size);
  for (const way of ways) {
    for (const name of sized) {
      const letter: Letter = letters[name];
      const lines = [
        ...(way.label ? small(label) : []),
        { width: letter.widthOf(figure), height: letter.line },
        ...(way.foot ? small(foot) : []),
      ];
      if (isInside(lines, hole, half)) return { letter: name, ...way };
    }
  }
  return null;
}

/** What is written inside a stretch of a bar: what it is called and its figures, if they fit whole. */
import type { Planned } from "@mixto/widgets-kit/parts/columns";
import type { Words } from "@mixto/widgets-kit/parts/ink";
import type { Part } from "@mixto/widgets-kit/parts/reading";
import type { Letter, Room } from "@mixto/widgets-kit/parts/room";
import type { Sayer } from "@mixto/widgets-kit/parts/say";
import type { FigureTone } from "@mixto/widgets-kit/plot-columns";

/** In pixels: before what is written, and between two figures of the same line. */
export const PAD = 8;
const BETWEEN = 7;

export interface Inside {
  readonly words: readonly Words[];
  /** It says all its figures: nobody has to look for them in another place. */
  readonly tells: boolean;
}

export const NOTHING_INSIDE: Inside = { words: [], tells: false };

interface Piece {
  readonly text: string;
  readonly letter: Words["letter"];
  readonly tone: FigureTone;
  readonly width: number;
  readonly size: Letter;
}

/** How many lines there are for what is written, by how tall the bar is. */
export const linesIn = (height: number, { row, small, caption }: Room["letters"]): 1 | 2 | 3 =>
  height >= row.line + small.line + caption.line + 8
    ? 3
    : height >= row.line + caption.line + 8
      ? 2
      : 1;

/** `figures`: the ones each part says, or none when only its name goes. */
export function insideOf(
  part: Part,
  width: number,
  height: number,
  {
    say,
    letters,
    columns,
    figures,
  }: {
    say: Sayer;
    letters: Room["letters"];
    columns: readonly Planned[];
    figures: boolean;
  },
): Inside {
  const room = width - 2 * PAD;
  const piece = (
    text: string,
    letter: Words["letter"],
    size: Letter,
    tone: FigureTone = "plain",
  ): Piece => ({ text, letter, tone, size, width: size.widthOf(text) });
  const name = piece(say.name(part), "name", letters.row);
  if (name.width > room || height < letters.row.line) return NOTHING_INSIDE;
  const alone = { words: placed([[name]], height), tells: false };
  if (!figures) return alone;
  const count = linesIn(height, letters);
  const [first, ...others] = columns.flatMap(({ key }, at) => {
    const { text, tone } = say.cell(key, part);
    if (text === "") return [];
    return [
      piece(text, at === 0 ? "figure" : "small", at === 0 ? letters.small : letters.caption, tone),
    ];
  });
  if (!first) return { ...alone, tells: columns.length > 0 };
  const lines =
    count === 3
      ? [[name], [first], others]
      : count === 2
        ? [[name], [first, ...others]]
        : [[name, first, ...others]];
  const fits = lines.every((line) => widthOf(line) <= room);
  return fits ? { words: placed(lines, height), tells: true } : alone;
}

const widthOf = (line: readonly Piece[]): number =>
  line.reduce((sum, { width }) => sum + width, BETWEEN * Math.max(0, line.length - 1));

/** One under another, in the middle of the bar. `y` is the middle of each line. */
function placed(lines: readonly (readonly Piece[])[], height: number): readonly Words[] {
  const written = lines.filter((line) => line.length > 0);
  const tall = (line: readonly Piece[]) => Math.max(...line.map(({ size }) => size.line));
  let y = (height - written.reduce((sum, line) => sum + tall(line), 0)) / 2;
  return written.flatMap((line) => {
    const middle = y + tall(line) / 2;
    y += tall(line);
    let x = PAD;
    return line.map(({ text, letter, tone, width }) => {
      const at = x;
      x += width + BETWEEN;
      return { text, letter, tone, x: at, y: middle };
    });
  });
}

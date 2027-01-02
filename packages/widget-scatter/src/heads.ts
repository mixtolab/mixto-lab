/**
 * How the name of a measure goes over its figures (ADR 0413): in a line if it is short and in two if
 * not, in the narrowest column where it is read whole. Widths are classes, in the space unit.
 */
export interface Head {
  /** How wide it is, in pixels. */
  readonly across: number;
  /** The class of a name in two lines; `null`, it goes in one. */
  readonly width: string | null;
}

const WIDTHS = [
  { units: 20, width: "w-20" },
  { units: 24, width: "w-24" },
  { units: 28, width: "w-28" },
  { units: 32, width: "w-32" },
] as const;
const WIDEST = WIDTHS[WIDTHS.length - 1] ?? WIDTHS[0];

/** In how many lines a text goes with this width, or none if a word does not fit in it. */
function linesIn(text: string, across: number, widthOf: (text: string) => number): number {
  let lines = 1;
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (widthOf(word) > across) return Number.POSITIVE_INFINITY;
    const longer = line === "" ? word : `${line} ${word}`;
    if (widthOf(longer) <= across) line = longer;
    else {
      lines += 1;
      line = word;
    }
  }
  return lines;
}

export function headOf(title: string, space: number, widthOf: (text: string) => number): Head {
  const across = widthOf(title);
  if (across <= WIDTHS[0].units * space) return { across, width: null };
  const found = WIDTHS.find(({ units }) => linesIn(title, units * space - 1, widthOf) <= 2);
  const { units, width } = found ?? WIDEST;
  return { across: units * space, width };
}

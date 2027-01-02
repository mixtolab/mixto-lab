/** A name in the width it has: whole, in lines that keep their words, or cut with what says so. */
import type { Letter } from "./room";

/** As much of a text as fits, with what says that it goes on. */
export function cutTo(text: string, width: number, letter: Letter): string {
  if (letter.widthOf(text) <= width) return text;
  const signs = [...text];
  for (let count = signs.length - 1; count > 0; count -= 1) {
    const cut = `${signs.slice(0, count).join("").trimEnd()}…`;
    if (letter.widthOf(cut) <= width) return cut;
  }
  return "";
}

/** Whether some names are still told apart once they are cut: two that read the same are none. */
export function tellsApart(names: readonly string[], width: number, letter: Letter): boolean {
  const whole = new Set(names);
  return new Set([...whole].map((name) => cutTo(name, width, letter))).size === whole.size;
}

/** In as few lines as its words let it, and no more than `most`: the last one carries the rest. */
export function inLines(text: string, width: number, letter: Letter, most = 2): readonly string[] {
  if (letter.widthOf(text) <= width) return [text];
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const last = lines.at(-1);
    const fits = last !== undefined && letter.widthOf(`${last} ${word}`) <= width;
    if (last !== undefined && (fits || lines.length === most))
      lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.map((line) => cutTo(line, width, letter));
}

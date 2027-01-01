/** A text as it is searched: without accents or capitals. */
export const plainText = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Where what is searched is in a text, as it is written; `null` if it is not there. */
export function foundAt(text: string, wanted: string): readonly [number, number] | null {
  if (wanted === "") return null;
  // One letter can take more or less room without its accent: it is counted letter by letter.
  const letters = [...text];
  const plain = letters.map(plainText);
  const start = plain.join("").indexOf(wanted);
  if (start < 0) return null;
  let read = 0;
  let from = 0;
  let to = text.length;
  let at = 0;
  let begun = false;
  for (const [index, letter] of letters.entries()) {
    const next = read + (plain[index]?.length ?? 0);
    if (!begun && next > start) {
      from = at;
      begun = true;
    }
    at += letter.length;
    if (begun && next >= start + wanted.length) {
      to = at;
      break;
    }
    read = next;
  }
  return [from, to];
}

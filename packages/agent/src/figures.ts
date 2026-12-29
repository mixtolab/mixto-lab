/**
 * No figure without its source (ADR 0300): every number a reply writes has to be one of those
 * that were sent. The model is told to copy figures as they are written, so this compares what is
 * written and needs to know nothing about languages, currencies or units.
 */

/**
 * A run of digits with the separators that can sit inside one number. A plain space only counts
 * between groups of thousands: one to three digits before it and exactly three after.
 */
const NUMBER =
  /\p{Nd}+(?:(?:[.,'’\u00a0\u202f]|(?<=(?<!\p{Nd})\p{Nd}{1,3}) (?=\p{Nd}{3}(?!\p{Nd})))\p{Nd}+)*/gu;

/** The numbers written in a text, the same whatever space separates their groups. */
export function figuresIn(text: string): readonly string[] {
  return (text.match(NUMBER) ?? []).map((figure) => figure.replace(/[\u00a0\u202f]/g, " "));
}

/** The sentences of a text. A dot between two digits does not end one. */
export function sentencesOf(text: string): readonly string[] {
  return text
    .split(/(?<=[.!?。！？])(?!\p{Nd})\s*|\n+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
}

/** A text without its last sentence: the one left open when the model runs out of room. */
export function withoutLastSentence(text: string): string {
  const lines = text.trimEnd().split("\n");
  const last = sentencesOf(lines.pop() ?? "").slice(0, -1);
  return [...lines, last.join(" ")].join("\n").trimEnd();
}

export interface Clipped {
  readonly text: string;
  readonly clipped: boolean;
}

/**
 * The first sentences that fit in `max` characters. It never cuts inside one, because half a
 * figure is another figure; so the first one stays whole even when it alone is longer.
 */
export function wholeSentences(text: string, max: number): Clipped {
  if (text.length <= max) return { text, clipped: false };
  const sentences = sentencesOf(text);
  let kept = sentences[0] ?? "";
  for (const sentence of sentences.slice(1)) {
    if (kept.length + 1 + sentence.length > max) return { text: kept, clipped: true };
    kept = `${kept} ${sentence}`;
  }
  return { text: kept, clipped: false };
}

export interface Checked {
  /** The text without the sentences that carried a figure of their own. */
  readonly text: string;
  readonly removed: number;
}

export function checkFigures(text: string, sent: ReadonlySet<string>): Checked {
  const sentences = sentencesOf(text);
  const kept = sentences.filter((sentence) => figuresIn(sentence).every((n) => sent.has(n)));
  return { text: kept.join(" "), removed: sentences.length - kept.length };
}

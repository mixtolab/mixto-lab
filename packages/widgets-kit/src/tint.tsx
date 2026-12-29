/** The palette colors a name can take. Whole class names, so Tailwind finds them. */
const TINTS = [
  "text-chart-1",
  "text-chart-2",
  "text-chart-3",
  "text-chart-4",
  "text-chart-5",
  "text-chart-6",
] as const;

/** The same text always gets the same color. */
export function tintOf(text: string): (typeof TINTS)[number] {
  let sum = 0;
  for (const char of text) sum = (sum * 31 + (char.codePointAt(0) ?? 0)) % 9973;
  return TINTS[sum % TINTS.length] ?? TINTS[0];
}

/**
 * The small mark that goes next to a name (ADR 0296): its initials (up to two words) in a square,
 * or in a circle for a person. It only helps to find a row: the name says it.
 */
export function NameMark({ name, round = false }: { name: string; round?: boolean }) {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toUpperCase();
  return (
    <span
      aria-hidden
      data-mark={round ? "avatar" : "tile"}
      className={`inline-flex size-7 shrink-0 items-center justify-center bg-muted text-caption font-strong ${
        round ? "rounded-pill" : "rounded-theme"
      } ${tintOf(name)}`}
    >
      {letters}
    </span>
  );
}

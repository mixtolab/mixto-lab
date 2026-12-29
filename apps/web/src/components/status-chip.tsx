import type { ReactNode } from "react";

const DOTS = {
  success: "bg-success",
  danger: "bg-danger",
  warning: "bg-warning",
  neutral: "bg-muted-foreground",
} as const;

const CHIP =
  "inline-flex items-center gap-1.5 whitespace-nowrap rounded-theme border px-2 py-0.5 text-caption font-emphasis text-foreground";

/**
 * A status in a list: a colored dot and the word, which is what says it.
 *
 * `reserve` are the words it changes between while the screen is used: it keeps the width of the
 * longest, so that on changing the line does not break and what is below does not move. They go as
 * style content, invisible: a screen reader does not read them and a search does not find them.
 */
export function StatusChip({
  tone,
  reserve,
  children,
}: {
  tone: keyof typeof DOTS;
  reserve?: readonly string[];
  children: ReactNode;
}) {
  const chip = (
    <span className={CHIP}>
      <span aria-hidden className={`size-1.5 rounded-pill ${DOTS[tone]}`} />
      {children}
    </span>
  );
  if (!reserve) return chip;
  return (
    <span className="inline-grid justify-items-start *:col-start-1 *:row-start-1">
      {chip}
      {reserve.map((word) => (
        <span key={word} aria-hidden className={`${CHIP} invisible`}>
          <span className="size-1.5" />
          <span data-word={word} className="before:content-[attr(data-word)]" />
        </span>
      ))}
    </span>
  );
}

/**
 * The change of an indicator as Tinta draws it (ADR 0149): an arrow and the percentage in the color
 * of its tone, without a box, and beside it what it is compared against. What is going up or down
 * and which tone falls to it are decided by `deltaDirection` and `deltaTone` of the design system,
 * the same as those of its badge. The direction also goes with words, for whoever does not see the
 * arrow. Whether a change is good or bad is not told by color alone: the word («better», «worse»)
 * is always there for a screen reader, and it shows when the arrow by itself would mislead, that
 * is, when going up is bad or going down is good (ADR 0296, which narrows ADR 0184 so the usual
 * case does not repeat it on every figure). With the period in progress (`pending`) it is not
 * judged: it goes in gray and without a word, because days are missing (ADR 0264).
 */
import {
  type BadgeTone,
  type DeltaDirection,
  type DeltaGoodWhen,
  type DeltaToneLabels,
  deltaDirection,
  deltaTone,
  deltaToneWord,
} from "@mixto/ui";

const TONE: Readonly<Record<BadgeTone, string>> = {
  neutral: "text-foreground",
  primary: "text-foreground",
  // A change for or against is not a status: it carries its own colors (ADR 0213).
  success: "text-trend-up",
  warning: "text-warning",
  danger: "text-trend-down",
};

/** The stroke of the arrow in a 14 box: it goes up, goes down or does not change. */
const ARROW: Readonly<Record<Exclude<DeltaDirection, "missing">, string>> = {
  up: "M7 12V2M3 6l4-4 4 4",
  down: "M7 2v10M3 8l4 4 4-4",
  flat: "M2.5 7h9",
};

export function Delta({
  change,
  text,
  goodWhen,
  labels,
  tones,
  note,
  pending = false,
}: {
  /**
   * The change as a fraction; `null` if it could not be calculated. It decides the arrow and the
   * color.
   */
  change: number | null;
  /** The change already written by the format function. */
  text: string;
  goodWhen: DeltaGoodWhen;
  /** The direction with words, in the screen language. */
  labels: Readonly<Record<DeltaDirection, string>>;
  /** The tone with words («mejor», «peor»), in the screen language. */
  tones: DeltaToneLabels;
  /** What it is compared against, already written («vs 176.940»), or `null`. */
  note: string | null;
  /** The current period is not over yet: the change does not say whether it is good or bad. */
  pending?: boolean | undefined;
}) {
  // `change` arrives already rounded as it is written (`numbers.ts`): it is not rounded again here.
  const direction = deltaDirection(change, null);
  if (direction === "missing") {
    return (
      <span data-direction={direction} className="text-caption text-muted-foreground">
        {labels.missing}
      </span>
    );
  }
  const tone = deltaTone(direction, pending ? "neither" : goodWhen);
  // Which word falls to each tone is decided by the design system, as in its badge.
  const word = deltaToneWord(tone);
  // «Up is good» is how an arrow reads on its own; only when that is false does the word show.
  const misleading = word !== null && (direction === "up") !== (word === "good");
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      <span
        data-direction={direction}
        data-tone={tone}
        className={`numeric inline-flex items-center gap-1 text-body font-emphasis ${pending ? "text-muted-foreground" : TONE[tone]}`}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 14 14"
          className="size-3 shrink-0 fill-none stroke-current stroke-(length:--mx-stroke-icon)"
        >
          <path d={ARROW[direction]} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="sr-only">{labels[direction]} </span>
        {text}
        {word === null ? null : (
          <span className={misleading ? "text-caption font-regular" : "sr-only"}>
            {" "}
            {tones[word]}
          </span>
        )}
      </span>
      {note === null ? null : (
        <span className="numeric min-w-0 break-words text-caption text-muted-foreground">
          {note}
        </span>
      )}
    </span>
  );
}

/** What is known of the parts, said at the end of the line of the title or beside the drawing. */
import { stretch } from "@mixto/widgets-kit/outline";
import { FIGURE_TONES } from "@mixto/widgets-kit/plot-columns";
import { useRef } from "react";
import { type Fact, fitFacts, type Told } from "./facts";
import type { Shades } from "./paint";
import { type Room, useLineRoom } from "./room";

/** In pixels: between two of them, and between what each one says. */
const BETWEEN = 16;
const INSIDE = 5;
const SWATCH = 8;
const WHOLE = stretch(0, SWATCH, 0, SWATCH, { left: 2, right: 2 });
const GONE = stretch(0.5, SWATCH - 0.5, 0.5, SWATCH - 0.5, { left: 1.5, right: 1.5 });

interface Shared {
  readonly facts: readonly Fact[];
  /** The color of the part a fact is about. */
  readonly shadesOf: (fact: Fact) => Shades;
  readonly onFact: (fact: Fact) => void;
  readonly marked: string | null;
}

/** How what it is about is seen in the drawing. */
function Swatch({ fact, shades }: { fact: Fact; shades: Shades }) {
  if (fact.sign === null) return null;
  const fill = { added: shades.full, strong: shades.strong, soft: shades.soft, gone: "none" };
  return (
    <svg
      aria-hidden="true"
      data-sign={fact.sign}
      viewBox={`0 0 ${SWATCH} ${SWATCH}`}
      className="size-2 shrink-0 overflow-visible"
    >
      {fact.sign === "gone" ? (
        <path
          d={GONE}
          fill="none"
          strokeDasharray="2 1.5"
          className="stroke-muted-foreground stroke-(length:--mx-border-thin)"
        />
      ) : (
        <path d={WHOLE} fill={fill[fact.sign]} />
      )}
    </svg>
  );
}

const TOUCH =
  "-mx-1.5 min-w-0 cursor-pointer rounded-theme-small border-0 bg-transparent px-1.5 text-left hover:bg-muted aria-pressed:bg-muted";

function widthOf({ sign, label, figure, detail }: Fact, told: Told, { caption }: Room["letters"]) {
  // The figure and its detail go a little stronger than the letter that measures them.
  const parts = [
    sign === null ? 0 : SWATCH,
    told.label ? caption.widthOf(label) : 0,
    told.figure ? caption.widthOf(figure) * 1.06 : 0,
    told.detail && detail !== "" ? caption.widthOf(detail) * 1.06 : 0,
  ].filter((width) => width > 0);
  return parts.reduce((sum, width) => sum + width, INSIDE * (parts.length - 1));
}

/** In the line of the title: as many as fit in what it leaves free. */
export function TitleFacts({
  facts,
  letters,
  shadesOf,
  onFact,
  marked,
}: Shared & { letters: Room["letters"] }) {
  const place = useRef<HTMLDivElement>(null);
  const room = useLineRoom(place);
  const fitted =
    room === null
      ? []
      : fitFacts(facts, room, (fact, told) => widthOf(fact, told, letters), BETWEEN);
  return (
    <div ref={place} className="flex min-w-0 items-center gap-4 text-caption whitespace-nowrap">
      {fitted.map((fact) => (
        <button
          key={fact.key}
          type="button"
          data-fact={fact.key}
          aria-pressed={marked === fact.key}
          onClick={() => onFact(fact)}
          aria-label={[fact.label, fact.figure, fact.detail].filter(Boolean).join(" ")}
          className={`${TOUCH} flex items-center gap-1`}
        >
          <Swatch fact={fact} shades={shadesOf(fact)} />
          {fact.told.label ? <span className="text-muted-foreground">{fact.label}</span> : null}
          {fact.told.figure ? <span className="numeric font-emphasis">{fact.figure}</span> : null}
          {fact.told.detail && fact.detail !== "" ? (
            <span
              className={`numeric ${fact.told.figure ? "" : "font-emphasis"} ${FIGURE_TONES[fact.tone]}`}
            >
              {fact.detail}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

/** The ones whose name and figure go whole in a column that narrow. */
export const factsIn = (facts: readonly Fact[], width: number, letters: Room["letters"]) =>
  facts.filter(
    ({ sign, label, figure }) =>
      (sign === null ? 0 : SWATCH + INSIDE + 1) + letters.caption.widthOf(label) <= width &&
      letters.small.widthOf(figure) <= width,
  );

/** Beside the drawing or under it: each one in two lines. Its detail leaves before its name is cut. */
export function StackedFacts({ facts, shadesOf, onFact, marked }: Shared) {
  return (
    <div className="flex min-w-0 flex-col gap-y-1.5">
      {facts.map((fact) => (
        <button
          key={fact.key}
          type="button"
          data-fact={fact.key}
          aria-pressed={marked === fact.key}
          onClick={() => onFact(fact)}
          className={`${TOUCH} block max-w-[calc(100%+--spacing(3))]`}
        >
          <span className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
            <Swatch fact={fact} shades={shadesOf(fact)} />
            <span className="min-w-0 truncate">{fact.label}</span>
          </span>
          <span className="flex h-(--mx-text-body-line) min-w-0 flex-wrap items-baseline gap-x-1.5 overflow-hidden">
            <span className="numeric min-w-0 max-w-full truncate text-body font-strong">
              {fact.figure}
            </span>
            {fact.detail === "" ? null : (
              <span className={`numeric shrink-0 text-caption ${FIGURE_TONES[fact.tone]}`}>
                {fact.detail}
              </span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}

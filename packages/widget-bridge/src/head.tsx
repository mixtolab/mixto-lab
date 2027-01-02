/** What it all came to, and everything that went each way: over the drawing or beside the title. */
import { countUp } from "@mixto/widgets-kit/entrance";
import { FIGURE_OF_PIECE, FIGURE_ON_PAGE, Figure } from "@mixto/widgets-kit/figure";
import { stretch } from "@mixto/widgets-kit/outline";
import type { Room } from "@mixto/widgets-kit/parts/room";
import { FIGURE_TONES } from "@mixto/widgets-kit/plot-columns";
import type { BridgeOptions } from "./options";
import type { Paints, Way } from "./paint";
import type { Path } from "./path";
import type { BridgeSayer } from "./say";

const SWATCH = 8;
const SQUARE = stretch(0, SWATCH, 0, SWATCH, { left: 2, right: 2 });
/** In the space unit: the line of the figure, and that of the sums when they go under it. */
const LINE = 8;
const UNDER = 6;
/** In pixels: what goes between the figure and the sums, and around what each of them says. */
const APART = 16;
const AROUND = 8 + SWATCH + 2 * 6;

interface Sum {
  readonly way: Way;
  readonly name: string;
  readonly text: string;
}
export function sumsOf({ up, down }: Path, say: BridgeSayer): readonly Sum[] {
  const all: readonly (Sum & { readonly value: number })[] = [
    { way: "up", name: say.up, text: say.moved(up), value: up },
    { way: "down", name: say.down, text: say.moved(down), value: down },
  ];
  return all.filter(({ value }) => value !== 0);
}

export interface HeadRoom {
  /** In the space unit; zero, nothing is said over the drawing. */
  readonly units: number;
  /** The sums go under the figure. */
  readonly two: boolean;
}

/** How much of the height it takes, which depends on whether all of it goes in one line. */
export function headRoom(
  path: Path,
  say: BridgeSayer,
  { showChange, showPercent, showSums }: BridgeOptions,
  { width, inset, letters: { display, small, caption } }: Room,
): HeadRoom {
  const { total } = say;
  const percent = showPercent && total.percent !== null ? small.widthOf(total.percent) + 8 : 0;
  const figure = (showChange ? display.widthOf(total.text(total.value)) : 0) + percent;
  const sums = showSums ? sumsOf(path, say) : [];
  if (figure === 0 && sums.length === 0) return { units: 0, two: false };
  if (figure === 0) return { units: UNDER, two: false };
  const wide = sums.reduce(
    (sum, { name, text }) => sum + caption.widthOf(name) + caption.widthOf(text) * 1.06 + AROUND,
    APART,
  );
  const two = sums.length > 0 && figure + wide > width - 2 * inset;
  return { units: LINE + (two ? UNDER : 0), two };
}

/** The figure and its percentage: `small`, in the line of the title. */
export function Came({
  say: { total, t, end },
  chosen: { showChange, showPercent },
  compares,
  small = false,
}: {
  say: BridgeSayer;
  chosen: BridgeOptions;
  compares: boolean;
  small?: boolean;
}) {
  const percent = showPercent ? total.percent : null;
  if (!showChange && percent === null) return null;
  return (
    <div data-came="" className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
      <span className="sr-only">{compares ? t("change") : end}</span>
      {showChange ? (
        <Figure
          text={total.text(total.value)}
          size={small ? FIGURE_ON_PAGE : FIGURE_OF_PIECE}
          count={countUp(total.value, total.text)}
          wholeUnit
        />
      ) : null}
      {percent === null ? null : (
        <span
          className={`numeric ${small ? "text-caption" : "text-body"} ${FIGURE_TONES[total.tone]}`}
        >
          {percent}
          {total.word === null ? null : <span className="sr-only"> {total.word}</span>}
        </span>
      )}
    </div>
  );
}

/** Each way with everything that went it; touching one leaves the other one behind. */
export function Sums({
  sums,
  paints,
  side,
  onSide,
}: {
  sums: readonly Sum[];
  paints: Paints;
  side: Way | null;
  onSide: (way: Way | null) => void;
}) {
  return (
    <div data-sums="" className="-mx-1.5 flex min-w-0 items-center gap-1">
      {sums.map(({ way, name, text }) => (
        <button
          key={way}
          type="button"
          data-side={way}
          aria-pressed={side === way}
          onClick={() => onSide(side === way ? null : way)}
          className="flex min-h-5 cursor-pointer items-center gap-1.5 rounded-theme-small border-0 bg-transparent px-1.5 text-caption whitespace-nowrap hover:bg-muted aria-pressed:bg-muted"
        >
          <svg aria-hidden="true" viewBox={`0 0 ${SWATCH} ${SWATCH}`} className="size-2 shrink-0">
            <path d={SQUARE} fill={paints[way].full} />
          </svg>
          <span className="text-muted-foreground">{name}</span>
          <span className="numeric font-emphasis text-foreground">{text}</span>
        </button>
      ))}
    </div>
  );
}

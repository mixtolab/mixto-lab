/**
 * The figure of an indicator (ADR 0149, «Pasos de texto nuevos»): large and in a thin weight, with
 * its unit (`M`, `%`, the currency that goes behind) smaller beside it. The text arrives already
 * written by the format function (ADR 0164); here only what goes after the last digit is separated
 * to give it another size. What is read and what a screen reader hears is the same text, whole.
 */
import { type CountUp, counting } from "./entrance";

/**
 * Up to the last digit is the figure; what follows, the unit. Without digits there is no figure.
 */
const PARTS = /^(.*\p{Nd})(\P{Nd}*)$/su;

export function splitFigure(text: string): { figure: string; unit: string } | null {
  const found = PARTS.exec(text);
  return found ? { figure: found[1] ?? "", unit: found[2] ?? "" } : null;
}

/**
 * The figure of a card or of a row: the base's «Cifra» (30/36), at every screen size. `display` is
 * the main figure, only one per page: the widget that has it asks for it.
 */
export const FIGURE_ON_PAGE = "text-display-small";
/** The page's main figure (`display`), from a wide cell; narrower, the common one. */
export const FIGURE_LEADING = "text-display-small @cell-md:text-display";
/**
 * The figure inside a drawing that grows with its cell: it follows the cell width (the theme's cell
 * breakpoints, `cellBreakpointScale`), to always fit inside the drawing.
 */
export const FIGURE_IN_DRAWING = "text-heading @cell-sm:text-title @cell-md:text-display-small";

/**
 * How the digits of an element count up on arriving (ADR 0302): its `ref`. The final value keeps
 * its place and is the only one a screen reader, a search or a copy finds: what it says on its way
 * is drawn over it (`[data-counting]` in `globals.css`), without its unit if that one is smaller.
 */
function arriving(count: CountUp | undefined, whole: boolean) {
  if (count === undefined) return undefined;
  const said = (share: number) => {
    const now = count(share);
    return whole ? now : (splitFigure(now)?.figure ?? now);
  };
  return counting(count, said);
}

export function Figure({
  text,
  size = FIGURE_ON_PAGE,
  wholeUnit = false,
  count,
}: {
  text: string;
  /** How it goes up to its value on arriving (`countUp`). */
  count?: CountUp | undefined;
  size?: string | undefined;
  /** The unit as large as the digits, as in the approved sample (ADR 0296). */
  wholeUnit?: boolean;
}) {
  const parts = splitFigure(text);
  return (
    <span
      ref={arriving(count, wholeUnit)}
      data-enter={count && "figure"}
      className={`numeric block min-w-0 break-words font-figure text-foreground ${size}`}
    >
      {parts === null ? (
        // A value that could not be written («Sin valor») is not shouted: it goes as a note.
        <span className="text-subtitle font-regular text-muted-foreground">{text}</span>
      ) : (
        <>
          {wholeUnit ? text : parts.figure}
          {wholeUnit || parts.unit === "" ? null : (
            <span className="text-subtitle font-regular">{parts.unit}</span>
          )}
        </>
      )}
    </span>
  );
}

/**
 * The figure of the base of ADR 0198 («Cifra» and «Cifra principal»): the unit goes at the same
 * size and weight as the digits (`48,2 M`). They are 30/36 and 56/60 at weight 650: `displaySmall`
 * and `display`.
 */
export const BASE_FIGURE = "text-display-small";
export const BASE_MAIN_FIGURE = "text-display";

export function BaseFigure({
  text,
  size = BASE_FIGURE,
  count,
}: {
  text: string;
  size?: string;
  count?: CountUp | undefined;
}) {
  const parts = splitFigure(text);
  return parts === null ? (
    // A value that could not be written («Sin valor») is not shouted: it goes as a note.
    <span data-figure="missing" className="block text-body text-muted-foreground">
      {text}
    </span>
  ) : (
    <span
      data-figure="value"
      ref={arriving(count, true)}
      data-enter={count && "figure"}
      className={`numeric block min-w-0 break-words font-figure text-foreground ${size}`}
    >
      {text}
    </span>
  );
}

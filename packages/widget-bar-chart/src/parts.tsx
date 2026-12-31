/**
 * The parts of a total, between the figure and its columns (ADR 0336): how much each one is, what
 * share it takes and how much it changed. Choosing one takes it to the base of the columns, where it
 * can be compared from one to another.
 */
import { ACCENT_FILL } from "@mixto/widgets-kit/bar";
import type { Accent } from "@mixto/widgets-kit/choices";
import { FIGURE_TONES, type FigureTone } from "@mixto/widgets-kit/plot-columns";

export interface SaidPart {
  readonly key: string;
  readonly name: string;
  readonly swatch: string;
  readonly accent: Accent;
  readonly text: string;
  /** From 0 to 1, of all of them; `null`, they are not the parts of a whole. */
  readonly share: number | null;
  readonly shareText: string | null;
  readonly change: {
    readonly text: string;
    readonly tone: FigureTone;
    readonly word: string;
  } | null;
}

/** From which share to which each part goes, on a line of a hundred. */
function stretches(parts: readonly SaidPart[]): readonly (readonly [SaidPart, number, number])[] {
  let from = 0;
  return parts.map((part) => {
    const start = from;
    from += (part.share ?? 0) * 100;
    return [part, start, from] as const;
  });
}

export function Parts({
  parts,
  label,
  chosen,
  onChoose,
}: {
  parts: readonly SaidPart[];
  label: string;
  chosen: string | null;
  onChoose: (key: string | null) => void;
}) {
  const whole = parts.every(({ share }) => share !== null);
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="sr-only">{label}</legend>
      {whole ? (
        <svg
          aria-hidden="true"
          viewBox="0 0 100 10"
          preserveAspectRatio="none"
          data-enter="line"
          className="h-3 w-full rounded-theme-small"
        >
          {stretches(parts).map(([{ key, accent }, from, to]) => (
            // biome-ignore lint/a11y/noStaticElementInteractions: the same is chosen in its row, also with the keyboard.
            <g key={key} onClick={() => onChoose(chosen === key ? null : key)}>
              <path
                d={`M${from} 0H${to}V10H${from}z`}
                className={`cursor-pointer ${ACCENT_FILL[accent]} ${
                  chosen === null || chosen === key ? "" : "opacity-40"
                }`}
              />
              {from > 0 ? (
                <path
                  d={`M${from} 0V10`}
                  vectorEffect="non-scaling-stroke"
                  className="stroke-card stroke-(length:--mx-border-thick)"
                />
              ) : null}
            </g>
          ))}
        </svg>
      ) : null}
      <div className="flex min-w-0 flex-col">
        {parts.map(({ key, name, swatch, text, shareText, change }) => (
          <button
            key={key}
            type="button"
            data-enter="row"
            aria-pressed={chosen === key}
            onClick={() => onChoose(chosen === key ? null : key)}
            className="-mx-1.5 flex min-w-0 cursor-pointer items-center gap-2 rounded-theme-small px-1.5 py-1 text-left text-body hover:bg-muted aria-pressed:bg-muted aria-pressed:font-emphasis max-md:min-h-touch"
          >
            <span aria-hidden="true" className={`size-2 shrink-0 rounded-theme-small ${swatch}`} />
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <span className="numeric shrink-0 font-emphasis">{text}</span>
            {shareText === null ? null : (
              <span className="numeric w-14 shrink-0 text-right text-muted-foreground">
                {shareText}
              </span>
            )}
            {change === null ? null : (
              <span className={`numeric w-16 shrink-0 text-right ${FIGURE_TONES[change.tone]}`}>
                {change.text}
                {change.word === "" ? null : <span className="sr-only"> {change.word}</span>}
              </span>
            )}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

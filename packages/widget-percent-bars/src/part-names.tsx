/** The names of the parts, over the bars: the one that is pressed is the one they are compared by. */

import { stretch } from "@mixto/widgets-kit/outline";
import type { Shades } from "@mixto/widgets-kit/parts/paint";

const DOT = stretch(0, 8, 0, 8, { left: 2, right: 2 });

export function PartNames({
  parts,
  first,
  colored,
  shadesOf,
  title,
  onPick,
}: {
  parts: readonly { readonly key: string; readonly name: string }[];
  first: string;
  /** Each one has its own color. */
  colored: boolean;
  shadesOf: (key: string) => Shades;
  title: string;
  onPick: (key: string) => void;
}) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-wrap gap-x-3 border-0 p-0">
      <legend className="sr-only">{title}</legend>
      {parts.map(({ key, name }) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === first}
          onClick={() => onPick(key)}
          className="inline-flex cursor-pointer items-center gap-1.25 border-0 bg-transparent p-0 text-caption text-muted-foreground hover:text-foreground aria-pressed:font-emphasis aria-pressed:text-foreground"
        >
          {colored || key === first ? (
            <svg viewBox="0 0 8 8" aria-hidden="true" className="size-2 shrink-0">
              <path d={DOT} fill={shadesOf(key).full} />
            </svg>
          ) : null}
          {name}
        </button>
      ))}
    </fieldset>
  );
}

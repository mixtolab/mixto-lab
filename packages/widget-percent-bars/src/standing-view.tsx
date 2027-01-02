/** Several bars that stand, one beside another: dates, or whatever somebody wants to see like that. */
import { coordinate } from "@mixto/widgets-kit/outline";
import type { Words } from "@mixto/widgets-kit/parts/ink";
import { letterClass, type Room } from "@mixto/widgets-kit/parts/room";
import { type KeyboardEvent, useId } from "react";
import { BandsView, lying, standing } from "./bands-view";
import { type Bar, cellOf } from "./crossing";
import type { Drawn } from "./drawn";
import { standingOf } from "./standing";

const DASHES = "4 3";
/** In pixels: under what is written at the foot of a bar. */
const FOOT = 3;

export function Standing({
  drawn,
  room: { width, inset, letters },
  dated,
  isSaid,
}: {
  drawn: Drawn;
  room: Room;
  dated: boolean;
  /** The share of everything is already in the title. */
  isSaid: boolean;
}) {
  const id = useId();
  const { layout, chosen, say, label, look, bandsIn, names, lit } = drawn;
  const { touches, pick, spoken, isChosen } = drawn;
  const { long, says, subject, share } = layout;
  const { bars } = layout.crossing;
  const text = width - 2 * inset;
  const whole = chosen.showLine ? says.whole : null;
  const found = standingOf({
    names: bars.map(says.name),
    dated,
    shares: share === null ? [] : bars.map((bar) => cellOf(bar, subject)),
    says,
    total: [...(whole === null || isSaid ? [] : [say.share(whole)]), say.total],
    lined: whole !== null,
    width: text,
    height: long,
    thickness: chosen.thickness,
    letters,
  });
  const { each, thick, plot, floor, inscribed, tag } = found;
  const line = whole === null ? null : floor - whole * floor;
  const { caption } = letters;
  const centered = (words: string, at: number, size: "small" | "caption") =>
    Math.min(
      Math.max(0, at - letters[size].widthOf(words) / 2),
      plot - letters[size].widthOf(words),
    );
  const first = (bar: Bar, middle: number): readonly Words[] => {
    const cell = cellOf(bar, subject);
    if (!inscribed || !cell?.share) return [];
    const { letter } = inscribed;
    if (cell.share * floor < letters[letter].line + FOOT) return [];
    const words = inscribed.text(cell);
    const y = floor - letters[letter].line / 2 - FOOT;
    const as = letter === "small" ? "figure" : "small";
    return [{ text: words, x: centered(words, middle, letter), y, letter: as, tone: "plain" }];
  };
  const half = ((tag?.length ?? 0) * caption.line) / 2;
  const above = line === null ? 0 : Math.min(Math.max(half, line), floor - half) - half;
  return (
    <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col gap-1.5 px-card">
      {names}
      {/* biome-ignore lint/a11y/useSemanticElements: it is a drawing, and what is in it is touched */}
      <svg
        role="group"
        aria-label={label}
        data-standing=""
        viewBox={`0 0 ${coordinate(text)} ${coordinate(long)}`}
        preserveAspectRatio="xMinYMin meet"
        className="block min-h-0 w-full flex-1 touch-manipulation overflow-visible"
      >
        {bars.map((bar, at) => {
          const left = at * each + (each - thick) / 2;
          const middle = left + thick / 2;
          const cell = cellOf(bar, subject);
          const isTouched = touches(bar, cell);
          const press = (event: KeyboardEvent) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            pick(bar, cell);
          };
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: with something to do it is a button
            <g
              key={bar.key}
              role={isTouched ? "button" : "img"}
              tabIndex={isTouched ? 0 : undefined}
              aria-label={`${says.name(bar)}: ${spoken(bar)}`}
              aria-current={cell && isChosen(cell) ? true : undefined}
              data-bar={bar.key}
              data-enter="column"
              onKeyDown={isTouched ? press : undefined}
            >
              {lit.has(bar.key) ? (
                <path d={lying(0, long)(at * each, (at + 1) * each)} className="fill-muted" />
              ) : null}
              <BandsView
                id={`${id}-${at}`}
                bands={bandsIn(bar, floor)}
                place={standing(left, left + thick, floor)}
                look={{ ...look, onPick: (one) => pick(bar, one) }}
                words={first(bar, middle)}
                written={({ cell, from, to }) => {
                  if (chosen.shares !== "all" || !inscribed) return null;
                  const words = inscribed.text(cell);
                  if (to - from < caption.line || caption.widthOf(words) > thick) return null;
                  const y = floor - (from + to) / 2;
                  return {
                    words: [{ text: words, x: 0, y, letter: "small", tone: "plain" }],
                    x: centered(words, middle, "caption"),
                  };
                }}
              />
              {found.names[at]?.map((words, turn) => (
                <text
                  key={words}
                  x={coordinate(centered(words, middle, "caption"))}
                  y={coordinate(floor + caption.line * (turn + 0.5) + 2)}
                  dominantBaseline="central"
                  className={`fill-muted-foreground ${letterClass("caption")}`}
                >
                  {words}
                </text>
              ))}
            </g>
          );
        })}
        {line === null ? null : (
          <g className="pointer-events-none">
            <path
              data-line=""
              d={`M0 ${coordinate(line)}H${coordinate(plot)}`}
              strokeDasharray={DASHES}
              fill="none"
              className="stroke-foreground stroke-(length:--mx-border-thin)"
            />
            {tag?.map((words, turn) => (
              <text
                key={words}
                x={coordinate(text - caption.widthOf(words))}
                y={coordinate(above + caption.line * (turn + 0.5))}
                dominantBaseline="central"
                className={`${turn < tag.length - 1 ? "fill-foreground" : "fill-muted-foreground"} ${letterClass("caption")}`}
              >
                {words}
              </text>
            ))}
          </g>
        )}
      </svg>
    </div>
  );
}

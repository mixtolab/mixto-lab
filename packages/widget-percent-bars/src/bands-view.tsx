/** A bar with its stretches, lying down in its line or standing among the others. */
import type { ChartTheme } from "@mixto/core";
import { stretch } from "@mixto/widgets-kit/outline";
import { Ink, inksOver, Lost, Outline, type Words } from "@mixto/widgets-kit/parts/ink";
import { inkOver, type Shades } from "@mixto/widgets-kit/parts/paint";
import type { Band, Bands } from "./bands";
import type { Cell } from "./crossing";

const ROUND = 2;

/** Where a stretch of a bar is: `from` and `to` along it, in the box of that bar. */
export type Place = (from: number, to: number, grow?: number) => string;

/** Lying down between two heights, or standing between two sides. */
export const lying =
  (top: number, bottom: number): Place =>
  (from, to, grow = 0) =>
    stretch(from - grow, to + grow, top - grow, bottom + grow, { left: ROUND, right: ROUND });
export const standing =
  (left: number, right: number, floor: number): Place =>
  (from, to, grow = 0) =>
    stretch(left - grow, right + grow, floor - to - grow, floor - from + grow, {
      left: Math.min(ROUND, (to - from) / 2),
      right: Math.min(ROUND, (to - from) / 2),
    });

export interface BandLook {
  readonly theme: ChartTheme;
  /** The colors of each part, by its key. */
  readonly shadesOf: (key: string) => Shades;
  /** One color for all: two that go together are told apart by how pale they are. */
  readonly single: boolean;
  /** The first one in the whole of its color, and the others too. */
  readonly strong: boolean;
  readonly others: boolean;
  /** What is told apart: pointed at or chosen. */
  readonly told: ReadonlySet<string>;
  readonly onPick: (cell: Cell) => void;
}

/** Pale enough to be behind, and its neighbor told apart from it. */
function behind({ turn }: Band, shades: Shades, { single, others }: BandLook): string {
  if (others) return shades.full;
  return single && turn % 2 === 1 ? shades.faint : shades.pale;
}

export function BandsView({
  id,
  bands: { bands, had, added, lost },
  place,
  look,
  words,
  written,
}: {
  id: string;
  bands: Bands;
  place: Place;
  look: BandLook;
  /** What is written at the edge where the first one starts. */
  words: readonly Words[];
  /** And in the middle of each of the others. */
  written: (band: Band) => { readonly words: readonly Words[]; readonly x: number } | null;
}) {
  const { theme, shadesOf, strong, told, onPick } = look;
  const [first] = bands.filter((band) => band.first);
  const shades = first ? shadesOf(first.cell.of) : null;
  const isPlain = added[1] === added[0] && lost[1] === lost[0];
  const cover = shades ? (isPlain && strong ? shades.full : shades.strong) : "";
  const spot = ([from, to]: readonly [number, number]) => (to - from < 0.1 ? "" : place(from, to));
  const over = inkOver(theme);
  const rest = bands.filter((band) => !band.first).map((band) => place(band.from, band.to));
  const full = cover === shades?.full;
  return (
    <>
      {bands.map((band) => {
        const { cell } = band;
        if (band.first || cell === undefined) return null;
        const own = shadesOf(cell.of);
        const fill = behind(band, own, look);
        const text = written(band);
        return (
          // With the keyboard it is chosen in the name of its bar.
          // biome-ignore lint/a11y/noStaticElementInteractions: see above
          <g
            key={cell.key}
            data-inner={cell.key}
            onClick={() => onPick(cell)}
            className="cursor-pointer"
          >
            <path d={place(band.from, band.to)} fill={fill} />
            {text ? (
              <Ink
                id={`${id}-${band.turn}`}
                words={text.words}
                x={text.x}
                strong=""
                rest={place(band.from, band.to)}
                inks={{ soft: () => over(fill), strong: over(fill) }}
              />
            ) : null}
          </g>
        );
      })}
      {first && shades ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: see above
        <g
          data-inner={first.cell.key}
          onClick={() => onPick(first.cell)}
          className="cursor-pointer"
        >
          <path data-stretch="had" d={spot(had)} fill={cover} />
          {spot(added) === "" ? null : (
            <path data-stretch="added" d={spot(added)} fill={shades.full} />
          )}
          {spot(lost) === "" ? null : (
            <>
              <path d={spot(lost)} fill={theme.background} />
              <Lost d={spot(lost)} />
            </>
          )}
        </g>
      ) : null}
      <g className="pointer-events-none">
        <Ink
          id={id}
          words={words}
          x={0}
          strong={full ? spot(had) : spot(added)}
          rest={[full ? "" : spot(had), spot(lost), ...rest].join("")}
          inks={
            shades
              ? inksOver(theme, full ? theme.background : cover, shades.full)
              : { soft: () => theme.text, strong: theme.text }
          }
        />
        {bands
          .filter(({ cell }) => told.has(cell.key))
          .map(({ cell, from, to }) => (
            <Outline key={cell.key} d={place(from, to, 1)} surface={theme.background} />
          ))}
      </g>
    </>
  );
}

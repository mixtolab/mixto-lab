/** The map on the page: each rectangle with what moved it, the titles over some of them and the outlines. */
import type { ChartTheme } from "@mixto/core";
import { block, coordinate } from "@mixto/widgets-kit/outline";
import { Ink, inksOver, Lost, Outline, useFocused } from "@mixto/widgets-kit/parts/ink";
import type { Shades } from "@mixto/widgets-kit/parts/paint";
import { type KeyboardEvent, type ReactNode, useId, useRef } from "react";
import type { Item, MapLayout, Region, Tile } from "./layout";
import type { Box } from "./squares";

const PLACES: Readonly<Record<string, 1 | -1>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};
/** From one rectangle to the next with the arrows: with two hundred of them, one stop is enough. */
function toNext({ key, currentTarget }: KeyboardEvent<SVGGElement>): boolean {
  const way = PLACES[key];
  if (way === undefined) return false;
  const all = [
    ...(currentTarget.ownerSVGElement?.querySelectorAll<SVGGElement>("[data-tile]") ?? []),
  ];
  const next = all[all.indexOf(currentTarget) + way];
  next?.focus();
  return next !== undefined;
}

/** Where who goes closer with the keyboard lands: on what goes back. */
const BACK_TO = "back";

const isPress = ({ key }: KeyboardEvent) => key === "Enter" || key === " ";

/** What a title is known by: what it is the title of may also be a rectangle. */
const titleOf = (region: Region): string => `title ${region.part.key}`;

/** The line a title takes, to touch it. */
const lineIn = ({ box }: Region): string => block(0, box.width, 0, 18);

const At = ({ box, children }: { box: Box; children: ReactNode }) => (
  <g transform={`translate(${coordinate(box.x)} ${coordinate(box.y)})`}>{children}</g>
);

export function MapView({
  layout,
  across,
  down,
  theme,
  label,
  coverOf,
  shadesOf,
  told,
  isChosen,
  spoken,
  onPick,
  opens,
  onOpen,
  back,
}: {
  layout: MapLayout;
  /** In pixels. */
  across: number;
  down: number;
  theme: ChartTheme;
  label: string;
  coverOf: (tile: Tile) => string;
  shadesOf: (item: Item) => Shades;
  /** The parts that are told apart. */
  told: ReadonlySet<string>;
  isChosen: (item: Item) => boolean;
  spoken: (item: Item) => string;
  onPick: (item: Item) => void;
  /** What touching a title does. */
  opens: (region: Region) => string;
  onOpen: (region: Region) => void;
  back: { readonly label: string; readonly onBack: () => void };
}) {
  const id = useId();
  // What was pressed is not there after going closer or back: who uses the keyboard goes on from here.
  const landing = useRef<string | null>(null);
  const lands = (place: string) => (node: SVGGElement | null) => {
    if (!node || landing.current !== place) return;
    landing.current = null;
    node.focus();
  };
  const { tiles, regions, head } = layout;
  const focused = useFocused();
  const held =
    tiles.find(({ item }) => item.key === focused.key) ??
    regions.find((region) => titleOf(region) === focused.key);
  const inks = inksOver(theme, theme.background, theme.text);
  // With the keyboard it is entered once, by what is chosen or by the first one.
  const chosen = tiles.find(({ item }) => isChosen(item));
  const stop = (chosen ?? tiles.find(({ item }) => item.one.row !== null))?.item.key;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a drawing is not a group of fields
    <svg
      role="group"
      aria-label={label}
      data-map=""
      viewBox={`0 0 ${coordinate(across)} ${coordinate(down)}`}
      preserveAspectRatio="xMinYMin meet"
      className="block size-full touch-manipulation overflow-visible"
    >
      {head ? (
        // biome-ignore lint/a11y/useSemanticElements: inside a drawing there is no button
        <g
          key={head.part.key}
          ref={lands(BACK_TO)}
          data-part={head.part.key}
          role="button"
          tabIndex={0}
          aria-label={back.label}
          onClick={back.onBack}
          onKeyDown={(event) => {
            if (!isPress(event)) return;
            event.preventDefault();
            landing.current = head.part.key;
            back.onBack();
          }}
          onFocus={focused.onFocus(BACK_TO)}
          onBlur={focused.onBlur}
          className="cursor-pointer outline-none"
        >
          <At box={head.box}>
            <path d={lineIn(head)} fill="transparent" />
            <path
              d="M6.5 5 2.5 9 6.5 13"
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="stroke-muted-foreground stroke-(length:--mx-stroke-line)"
            />
            <Ink id="" words={head.title} x={0} strong="" rest={lineIn(head)} inks={inks} />
          </At>
        </g>
      ) : null}
      {regions.map((region) =>
        region.title.length === 0 ? null : (
          // biome-ignore lint/a11y/useSemanticElements: inside a drawing there is no button
          <g
            key={region.part.key}
            ref={lands(region.part.key)}
            data-part={region.part.key}
            data-enter="column"
            data-enter-at={coordinate(region.box.x / Math.max(across, 1))}
            role="button"
            tabIndex={0}
            aria-label={opens(region)}
            onClick={() => onOpen(region)}
            onKeyDown={(event) => {
              if (!isPress(event)) return;
              event.preventDefault();
              landing.current = BACK_TO;
              onOpen(region);
            }}
            onFocus={focused.onFocus(titleOf(region))}
            onBlur={focused.onBlur}
            className="cursor-pointer outline-none"
          >
            <At box={region.box}>
              <path d={lineIn(region)} fill="transparent" />
              <Ink id="" words={region.title} x={0} strong="" rest={lineIn(region)} inks={inks} />
            </At>
          </g>
        ),
      )}
      {tiles.map((tile, at) => {
        const { item, box, had, added, lost, words } = tile;
        const { one, of } = item;
        const shades = shadesOf(item);
        const cover = coverOf(tile);
        const isPicked = one.row !== null;
        // What was gathered inside a part is known by what it is in.
        const isInner = of !== null && one.kind === "part";
        const { width: wide, height: tall } = box;
        return (
          // biome-ignore lint/a11y/noStaticElementInteractions: what has a row is a button
          <g
            key={item.key}
            data-part={isInner ? undefined : (of?.key ?? one.key)}
            data-inner={isInner ? item.key : undefined}
            data-tile={isPicked ? "" : undefined}
            data-enter="column"
            data-enter-at={coordinate((box.x + wide / 2) / Math.max(across, 1))}
            role={isPicked ? "button" : "img"}
            tabIndex={isPicked ? (item.key === stop ? 0 : -1) : undefined}
            aria-label={spoken(item)}
            aria-current={isPicked && isChosen(item) ? true : undefined}
            onClick={() => onPick(item)}
            onKeyDown={(event) => {
              if (!isPicked) return;
              if (isPress(event)) onPick(item);
              else if (!toNext(event)) return;
              event.preventDefault();
            }}
            onFocus={focused.onFocus(item.key)}
            onBlur={focused.onBlur}
            className={isPicked ? "cursor-pointer outline-none" : undefined}
          >
            <At box={box}>
              {had === "" ? null : <path data-stretch="had" d={had} fill={cover} />}
              {added === "" ? null : <path data-stretch="added" d={added} fill={shades.full} />}
              <Lost d={lost} />
              <Ink
                id={`${id}-${at}`}
                words={words}
                x={0}
                strong={added}
                rest={had + lost}
                inks={inksOver(theme, had === "" ? theme.background : cover, shades.full)}
              />
              <path d={`M0 0H${coordinate(wide)}V${coordinate(tall)}H0Z`} fill="transparent" />
            </At>
          </g>
        );
      })}
      {regions
        .filter(({ part }) => told.has(part.key))
        .map(({ part, box, outline }) => (
          <At key={part.key} box={box}>
            <Outline d={outline} surface={theme.background} />
          </At>
        ))}
      {tiles
        .filter(({ item }) => told.has(item.key) || isChosen(item))
        .map(({ item, box, outline }) => (
          <At key={item.key} box={box}>
            <Outline d={outline} surface={theme.background} />
          </At>
        ))}
      {held ? (
        <At box={held.box}>
          <Outline d={held.outline} surface={theme.background} says="focus" />
        </At>
      ) : null}
      {head && focused.key === BACK_TO ? (
        <At box={head.box}>
          <Outline d={lineIn(head)} surface={theme.background} says="focus" />
        </At>
      ) : null}
    </svg>
  );
}

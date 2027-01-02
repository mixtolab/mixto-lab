/** What is known of the box once it is on the page: its size, and how much each letter takes. */
import { type RefObject, useLayoutEffect, useState } from "react";

/** The letters a figure can have, from the largest, and those of a table. */
const LETTERS = {
  display: "text-display font-figure",
  title: "text-title font-figure",
  heading: "text-heading font-figure",
  subtitle: "text-subtitle font-figure",
  small: "text-body font-figure",
  row: "text-body",
  caption: "text-caption",
} as const;
export type LetterName = keyof typeof LETTERS;
const NAMES = Object.keys(LETTERS) as readonly LetterName[];
/** The class that writes with each letter: it has to be the one that was measured. */
export const letterClass = (name: LetterName): string => `numeric ${LETTERS[name]}`;

export interface Letter {
  readonly size: number;
  readonly line: number;
  readonly widthOf: (text: string) => number;
}

export interface Room {
  readonly width: number;
  readonly height: number;
  /** The padding of the cell: where what is written starts. */
  readonly inset: number;
  readonly letters: Readonly<Record<LetterName, Letter>>;
}

/** What is written with each letter, only while it is measured, to know how wide a figure is. */
const FIGURES = "0000000000";

/** The measures of the theme, on the page: a script cannot know how much a class takes. */
export function Ruler() {
  return (
    <div data-parts-ruler="" aria-hidden="true" className="invisible absolute h-0 overflow-hidden">
      <i className="block w-card" />
      {NAMES.map((name) => (
        <i key={name} className={`not-italic ${letterClass(name)}`} />
      ))}
    </div>
  );
}

/**
 * Measures with a letter, once per text. A pen does not know that the figures of a table are all as
 * wide as each other, nor the air after each letter: both are read from the page.
 */
export function letterOf(sample: Element): Letter {
  const style = getComputedStyle(sample);
  const { fontStyle, fontWeight, fontSize, fontFamily, lineHeight } = style;
  const size = Number.parseFloat(fontSize) || 0;
  const air = Number.parseFloat(style.letterSpacing) || 0;
  sample.textContent = FIGURES;
  const figure = sample.getBoundingClientRect().width / FIGURES.length;
  sample.textContent = "";
  const pen = document.createElement("canvas").getContext("2d");
  if (pen) pen.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
  const known = new Map<string, number>();
  return {
    size,
    line: Number.parseFloat(lineHeight) || size,
    widthOf: (text) => {
      const before = known.get(text);
      if (before !== undefined) return before;
      const words = text.replace(/\d/g, "");
      const width = pen
        ? pen.measureText(words).width + words.length * air + (text.length - words.length) * figure
        : (text.length * size) / 2;
      known.set(text, width);
      return width;
    },
  };
}

const lettersOf = (samples: readonly Element[]): Room["letters"] => {
  const at = (name: LetterName) => {
    const sample = samples[NAMES.indexOf(name)];
    return sample ? letterOf(sample) : { size: 0, line: 0, widthOf: () => 0 };
  };
  return {
    display: at("display"),
    title: at("title"),
    heading: at("heading"),
    subtitle: at("subtitle"),
    small: at("small"),
    row: at("row"),
    caption: at("caption"),
  };
};

/** The room of the box that carries `ref`, with the `Ruler` inside; `null` until it is seen. */
export function useRoom(ref: RefObject<HTMLElement | null>): Room | null {
  const [room, setRoom] = useState<Room | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    const ruler = box?.querySelector("[data-parts-ruler]");
    if (!box || !ruler) return;
    const [card, ...samples] = [...ruler.children];
    let letters = lettersOf(samples);
    const measure = () => {
      const next = {
        width: box.clientWidth,
        height: box.clientHeight,
        inset: card?.clientWidth ?? 0,
      };
      setRoom((before) =>
        before?.width === next.width &&
        before.height === next.height &&
        before.inset === next.inset &&
        before.letters === letters
          ? before
          : { ...next, letters },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    // The letter of the theme may arrive later, and it is not as wide as the one that waits for it.
    let gone = false;
    void document.fonts?.ready.then(() => {
      if (gone) return;
      letters = lettersOf(samples);
      measure();
    });
    return () => {
      gone = true;
      observer.disconnect();
    };
  }, [ref]);
  return room;
}

/** In pixels: between the title and what is said after it. */
const AFTER_TITLE = 16;

/**
 * The line of the title `place` is in: that of its own cell, which may be inside another one. Out of
 * a cell nothing shares its line.
 */
export function titleLine(place: HTMLElement): HTMLElement | null {
  const title = place.closest("[data-mx-cell]")?.querySelector("h2");
  return title?.parentElement ?? place.parentElement;
}

/** What the title leaves free in its line, for what `ref` carries at its end; `null` until seen. */
export function useLineRoom(ref: RefObject<HTMLElement | null>): number | null {
  const [room, setRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const line = ref.current && titleLine(ref.current);
    if (!line) return;
    const measure = () => {
      const title = line.querySelector(":scope > h2");
      const range = document.createRange();
      if (title) range.selectNodeContents(title);
      const taken = title ? range.getBoundingClientRect().width + AFTER_TITLE : 0;
      setRoom(line.clientWidth - taken);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    return () => observer.disconnect();
  }, [ref]);
  return room;
}

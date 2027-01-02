/**
 * What the browser says of the compact table: how wide it is, with which letters, and how tall a row
 * is. Its widths are worked out from it (`measure.ts`, `fit.ts`), and nothing is known before.
 */
import { useLayoutEffect, useState } from "react";
import { type Letter, type Ruler, rulerOf } from "./measure";

/** With which letters a table is written, and how much wider they are than those of 16 px. */
export interface Letters {
  readonly ruler: Ruler;
  /** The letter of the page against one of 16 px. */
  readonly scale: number;
  readonly size: number;
}

/** What the browser says of this table: how wide it is, with which letters, how tall a row is. */
export interface Seen {
  /** The same while the letters are. */
  readonly letters: Letters;
  /** The air of the card, and the width, in pixels of that page. */
  readonly card: number;
  readonly width: number;
  readonly row: number;
  /** It is touched with a finger: its rows are tall whatever they have. */
  readonly coarse: boolean;
}

export const LETTERS: readonly Letter[] = ["figure", "strong", "small", "head"];
export const LETTER: Readonly<Record<Letter, string>> = {
  figure: "text-body",
  strong: "text-body font-strong",
  small: "text-caption",
  head: "text-caption font-emphasis",
};

/** The size of the page and of this table, as they are now and when they change. */
export function useSeen(box: { readonly current: HTMLElement | null }): Seen | null {
  const [seen, setSeen] = useState<Seen | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    let fonts = "";
    let ruler: Ruler | null = null;
    let letters: Letters | null = null;
    const read = () => {
      const part = (name: string) => element.querySelector(`[data-measure="${name}"]`);
      const font = (letter: Letter) => {
        const probe = part(letter);
        if (!probe) return "";
        const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(probe);
        return `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
      };
      const [figure = "", strong = "", small = "", head = ""] = LETTERS.map(font);
      // A letter that has just loaded is called the same, and is as wide as it is.
      const now = `${figure}|${strong}|${small}|${head}|${document.fonts?.status ?? ""}`;
      if (now !== fonts || ruler === null) {
        fonts = now;
        ruler = rulerOf({ figure, strong, small, head });
      }
      const scale = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
      const width = element.clientWidth;
      if (ruler === null || !(scale > 0) || width === 0) return;
      const size = Number.parseFloat(getComputedStyle(part("figure") ?? element).fontSize);
      if (letters?.ruler !== ruler || letters.scale !== scale || letters.size !== size) {
        letters = { ruler, scale, size };
      }
      const next: Seen = {
        letters,
        card: (part("card")?.getBoundingClientRect().width ?? 0) / scale,
        width: width / scale,
        row: part("row")?.getBoundingClientRect().width ?? 0,
        coarse: window.matchMedia?.("(pointer: coarse)").matches ?? false,
      };
      setSeen((before) =>
        before &&
        before.letters === next.letters &&
        before.card === next.card &&
        before.width === next.width &&
        before.row === next.row &&
        before.coarse === next.coarse
          ? before
          : next,
      );
    };
    read();
    let gone = false;
    document.fonts?.ready.then(() => {
      if (!gone) read();
    });
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    // The rows get taller when their names go in two lines, and the table is as wide as it was.
    const row = element.querySelector('[data-measure="row"]');
    if (row) observer.observe(row);
    return () => {
      gone = true;
      observer.disconnect();
    };
  }, [box]);
  return seen;
}

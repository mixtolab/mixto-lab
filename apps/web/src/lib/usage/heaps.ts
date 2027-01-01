/**
 * Where each page goes in the drawing of the use (ADR 0401). One heap per group, from the pages opened
 * today to the ones nobody has opened. An opened page is a circle whose area is its openings; one that
 * nobody opened this month has no size to show, so it is a tag with its name.
 *
 * It only places things: no text is measured in the page, and the same pages always fall the same way.
 */
import { USAGE_DAYS, USAGE_GROUPS, type UsageGroup, type UsedPage, usageGroup } from "./page-usage";

export const HEAPS_HEIGHT = 400;
/** What goes under the floor: the name of each group and how many pages it has. */
export const HEAPS_FOOT = 48;

const MIN_RADIUS = 5;
/** On a small laptop the tags give way: what is used has to be told apart too. */
const tagWidthIn = (width: number) => (width < 1_080 ? 116 : 132);
const TAG_STEP = 28;
export const TAG_HEIGHT = 24;
const TAGS_HIGH = Math.floor((HEAPS_HEIGHT - 44) / TAG_STEP);
/** Of the drawing, what the tags can take before they give way to rings without a name. */
const TAGS_SHARE = 0.6;
/** What the name of a group needs: those of months are longer than those of days. */
const GROUP_MIN = { days: 84, months: 108 };
const SIDE = 10;

export interface Circle {
  page: UsedPage;
  x: number;
  y: number;
  r: number;
  /** The name, in one line or two, if it fits; and whether its figure also does. */
  lines: string[];
  size: number;
  figure: boolean;
}
export interface Tag {
  page: UsedPage;
  x: number;
  y: number;
  width: number;
  text: string;
}
export interface HeapGroup {
  id: UsageGroup;
  x: number;
  width: number;
  count: number;
}
export interface Heaps {
  groups: HeapGroup[];
  circles: Circle[];
  tags: Tag[];
}

/** Roughly how wide a text is: a little more than it will be, so that nothing comes out of its circle. */
export function textWidth(text: string, size: number): number {
  let ems = 0;
  for (const char of text) {
    if (/[iljtfrI.,:;'’|!()[\] ]/.test(char)) ems += 0.33;
    else if (/[mwMW@%]/.test(char)) ems += 0.9;
    else if (/\p{Nd}/u.test(char)) ems += 0.62;
    else if (/\p{Lu}/u.test(char)) ems += 0.68;
    else if (/[\u2e80-\u{10ffff}]/u.test(char)) ems += 1.05;
    else ems += 0.55;
  }
  return ems * size;
}

/** How far apart the lines written in a circle are. */
export const LINE = 14;

/** The name in one line, and every way of cutting it in two. */
function cuts(name: string): string[][] {
  const words = name.split(/\s+/);
  return [
    [name],
    ...words
      .slice(1)
      .map((_, at) => [words.slice(0, at + 1).join(" "), words.slice(at + 1).join(" ")]),
  ];
}

/**
 * The name inside a circle, and whether its figure goes with it. A circle narrows upwards and
 * downwards, so each line is measured against the width there is at its height. `null` if it does not
 * fit in any way: pointing at the circle says it.
 */
export function written(
  name: string,
  figure: string,
  r: number,
): { lines: string[]; size: number; figure: boolean } | null {
  const fits = (rows: readonly [text: string, size: number][]) =>
    rows.every(([text, size], at) => {
      const away = Math.abs(at - (rows.length - 1) / 2) * LINE + size / 2;
      return away < r && textWidth(text, size) <= 2 * Math.sqrt(r * r - away * away) - 6;
    });
  for (const withFigure of [true, false]) {
    for (const size of [12, 11]) {
      const ways = cuts(name)
        .filter((lines) => {
          const rows = lines.map((line): [string, number] => [line, size]);
          return fits(withFigure ? [...rows, [figure, 11]] : rows);
        })
        .sort(
          (a, b) =>
            a.length - b.length ||
            Math.max(...a.map((line) => textWidth(line, size))) -
              Math.max(...b.map((line) => textWidth(line, size))),
        );
      if (ways[0]) return { lines: ways[0], size, figure: withFigure };
    }
  }
  return null;
}

/** The text that fits, with an ellipsis if it was cut. */
export function shortened(text: string, size: number, width: number): string {
  if (textWidth(text, size) <= width) return text;
  const chars = [...text];
  while (chars.length > 1 && textWidth(`${chars.join("")}…`, size) > width) chars.pop();
  return `${chars.join("").trimEnd()}…`;
}

export function circleOf(page: UsedPage, x: number, y: number, r: number): Circle {
  const text = written(page.name, String(page.opens), r - 1);
  return {
    page,
    x,
    y,
    r,
    lines: text?.lines ?? [],
    size: text?.size ?? 12,
    figure: text?.figure ?? false,
  };
}

export const radiusOf = (opens: number, scale: number): number =>
  Math.max(MIN_RADIUS, scale * Math.sqrt(opens));

interface Placed {
  page: UsedPage;
  x: number;
  y: number;
  r: number;
}

/**
 * Lets the circles fall one by one, each to the lowest place it finds. The most opened go first, so
 * they stay at the bottom. `null` if they do not fit in the height.
 */
function pile(pages: readonly UsedPage[], width: number, scale: number): Placed[] | null {
  const placed: Placed[] = [];
  for (const page of pages) {
    const r = Math.min(width / 2 - 1, radiusOf(page.opens, scale)) + 0.6;
    const places = Math.max(1, Math.ceil((width - 2 * r) / Math.max(2.5, width / 120)));
    let best = { x: r, y: Number.NEGATIVE_INFINITY };
    for (let at = 0; at <= places; at += 1) {
      const x = r + ((width - 2 * r) * at) / places;
      let y = HEAPS_HEIGHT - r;
      for (const under of placed) {
        const apart = Math.abs(x - under.x);
        const touch = r + under.r;
        if (apart < touch) y = Math.min(y, under.y - Math.sqrt(touch * touch - apart * apart));
      }
      if (y > best.y + 0.01) best = { x, y };
    }
    if (best.y - r < 12) return null;
    placed.push({ page, ...best, r });
  }
  return placed;
}

/** Whether the pages of a group were opened in the days that are counted, and so have a size. */
export const isSized = ({ upTo }: { upTo: number | null }) => upTo !== null && upTo <= USAGE_DAYS;

/**
 * The pages in their groups, the most opened first. It is also the order the arrows go through. A
 * group from before the openings were counted is not there: nobody can be in it yet.
 */
export const groupedPages = (pages: readonly UsedPage[], sinceDays: number) =>
  USAGE_GROUPS.filter(
    ({ upTo }, at) => upTo === null || sinceDays > (USAGE_GROUPS[at - 1]?.upTo ?? -1),
  ).map(({ id, upTo }) => ({
    id,
    upTo,
    pages: pages
      .filter((page) => usageGroup(page.daysAgo) === id)
      .sort((a, b) => b.opens - a.opens || a.name.localeCompare(b.name)),
  }));

export function heaps(pages: readonly UsedPage[], sinceDays: number, width: number): Heaps {
  const tagWidth = tagWidthIn(width);
  const groups = groupedPages(pages, sinceDays).map((group) => ({
    ...group,
    sized: isSized(group),
  }));
  const tagged = ({ pages }: { pages: readonly UsedPage[] }) =>
    Math.max(GROUP_MIN.months, Math.ceil(pages.length / TAGS_HIGH) * tagWidth);
  const named = groups.reduce((sum, g) => sum + (g.sized ? 0 : tagged(g)), 0) <= width * TAGS_SHARE;

  // Each heap takes the width its pages ask for, and none less than what its name needs.
  const still = (g: (typeof groups)[number]) => (g.sized || !named ? null : tagged(g));
  const least = (g: (typeof groups)[number]) => (g.sized ? GROUP_MIN.days : GROUP_MIN.months);
  const weight = (g: (typeof groups)[number]) =>
    g.pages.reduce((sum, page) => sum + Math.max(page.opens, g.sized ? 1 : 4), 0) ** 0.8;
  const flowing = groups.filter((g) => still(g) === null);
  const free = width - groups.reduce((sum, g) => sum + (still(g) ?? least(g)), 0);
  const total = flowing.reduce((sum, g) => sum + weight(g), 0);
  let x = 0;
  const places = groups.map((g) => {
    const share = total === 0 ? 1 / flowing.length : weight(g) / total;
    const wide = still(g) ?? least(g) + free * share;
    const place = { ...g, x, width: wide };
    x += wide;
    return place;
  });

  const falling = places.filter((g) => g.sized || !named);
  // As if the circles covered what they can of the widest heap; from there, down until all fit.
  let scale = Math.min(
    4,
    ...falling
      .filter((g) => g.pages.length > 0)
      .map((g) =>
        Math.sqrt(
          (0.84 * (g.width - 2 * SIDE) * HEAPS_HEIGHT) /
            (Math.PI *
              Math.max(
                1,
                g.pages.reduce((sum, page) => sum + page.opens, 0),
              )),
        ),
      ),
  );
  let piles: (Placed[] | null)[] = [];
  for (let tries = 0; tries < 60; tries += 1) {
    piles = falling.map((g) => pile(g.pages, g.width - 2 * SIDE, scale));
    if (piles.every((one) => one !== null)) break;
    scale *= 0.95;
  }

  return {
    groups: places.map(({ id, x, width, pages }) => ({ id, x, width, count: pages.length })),
    circles: falling.flatMap((g, at) =>
      (piles[at] ?? []).map(({ page, x, y, r }) => circleOf(page, g.x + SIDE + x, y, r - 0.6)),
    ),
    tags: places.flatMap((g) =>
      g.sized || !named
        ? []
        : g.pages.map((page, at) => ({
            page,
            x: g.x + 6 + Math.floor(at / TAGS_HIGH) * tagWidth,
            y: HEAPS_HEIGHT - TAG_STEP * ((at % TAGS_HIGH) + 1) + 2,
            width: tagWidth - 12,
            text: shortened(page.name, 12, tagWidth - 28),
          })),
    ),
  };
}

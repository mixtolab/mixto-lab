/** What the tests of the treemap share: what arrives, in its slots, and how it is drawn. */
import type { WidgetData, WidgetResult } from "@mixto/widgets";
import {
  type Drawn,
  dataOf,
  dimension,
  type Given,
  markup,
  measure,
  propsOf,
  roomOf,
  saying,
} from "@mixto/widgets-kit/parts/testing";
import { Treemapped } from "./component";
import { ALL_OF_IT, layoutMap, type MapLayout, type Opened } from "./layout";
import { readOptions } from "./options";

export const GENRE = dimension("genre", { label: "Genre" });

/** With two fields, both go in the same slot. */
const inSlots = (result: WidgetResult): WidgetResult => {
  const { within, ...slots } = result.slots;
  return within
    ? { ...result, slots: { ...slots, category: [...(slots.category ?? []), ...within] } }
    : result;
};
export function mapData(given: Given): WidgetData {
  const { main, wholes, ...data } = dataOf(given);
  const { parts, ...others } = wholes ?? {};
  return {
    ...data,
    main: inSlots(main),
    ...(wholes ? { wholes: { ...others, ...(parts === undefined ? {} : { groups: parts }) } } : {}),
  };
}

export const LETTERS = roomOf(600, 300).letters;

/** What goes where, without drawing it. */
export function laidOut(
  given: Given,
  [width, height]: readonly [number, number],
  options: object = {},
  opened: Opened = ALL_OF_IT,
): MapLayout {
  const { reading, chosen, say } = saying(given, options, readOptions);
  return layoutMap({ reading, chosen, say, letters: LETTERS, width, height, opened });
}
/** What is read in each rectangle, in its order. */
export const readIn = ({ tiles }: Pick<MapLayout, "tiles">): readonly string[] =>
  tiles.map(({ words }) => words.map(({ text }) => text).join(" "));
export const readOver = (regions: MapLayout["regions"]): readonly string[] =>
  regions.map(({ title }) => title.map(({ text }) => text).join(" "));

export function drawn(
  given: Given,
  [width, height]: readonly [number, number],
  options: unknown = {},
  more: Drawn = {},
): string {
  const view = { ...propsOf(given, options, more), data: mapData(given) };
  return markup(<Treemapped view={view} room={roomOf(width, height)} />, more.language);
}

/** The loans of some libraries, now and before: six and the small ones. */
export const LIBRARIES: Given = {
  compared: true,
  rows: [
    ["Central", 5000, 4600],
    ["Harbor", 2600, 2900],
    ["Riverside", 1400, 1400],
    ["Hill", 700, 420],
    ["Old Town", 160, 150],
    ["North", 90, 110],
    ["Van one", 30, 20],
    ["Van two", 20, 25],
  ],
};
/** And what was lent in each one. */
export const GENRES: Given = {
  compared: true,
  within: GENRE,
  rows: [
    ["Central", "Novel", 3000, 2700],
    ["Central", "Comic", 1200, 1300],
    ["Central", "Poetry", 800, 600],
    ["Harbor", "Novel", 1500, 1700],
    ["Harbor", "Comic", 1100, 1200],
    ["Hill", "Novel", 500, 300],
    ["Hill", "Poetry", 200, 120],
  ],
};
export const RATE = measure("late", {
  label: "Late",
  agg: "avg",
  type: "decimal",
  format: "percent",
});
/** Averages: no one knows what some of them make together. */
export const LATE: Given = {
  compared: true,
  value: RATE,
  rows: [
    ["Central", 0.12, 0.1],
    ["Harbor", 0.09, 0.11],
    ["Hill", 0.05, 0.05],
  ],
  whole: [0.1, 0.095],
};

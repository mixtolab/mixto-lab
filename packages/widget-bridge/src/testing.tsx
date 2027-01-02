/** What the tests of the bridge share: several subjects, so that none of them is the one it is made for. */
import {
  type Drawn,
  dimension,
  type Given,
  markup,
  measure,
  propsOf,
  roomOf,
  saying,
  textOf,
  write,
} from "@mixto/widgets-kit/parts/testing";
import { useTranslations } from "next-intl";
import { Bridged, type Opened } from "./component";
import { type Layout, layoutBridge } from "./layout";
import { readOptions } from "./options";
import { pathOf } from "./path";
import { type BridgeSayer, type BridgeTranslate, bridgeSayer } from "./say";

/** The loans of some libraries, now and before: some went up, some went down and one is the same. */
export const LIBRARIES: Given = {
  compared: true,
  rows: [
    ["Central", 5000, 4600],
    ["Harbor", 2600, 2900],
    ["Riverside", 1400, 1400],
    ["Hill", 700, 420],
    ["North", 90, 110],
    ["Van", 80, 70],
  ],
};

/** The same with what was lent in each one. */
export const GENRES: Given = {
  compared: true,
  within: dimension("genre", { label: "Genre" }),
  rows: [
    ["Central", "Novel", 3000, 2700],
    ["Central", "Poetry", 1200, 1040],
    ["Central", "Comics", 800, 860],
    ["Harbor", "Novel", 1600, 1700],
    ["Harbor", "Poetry", 1000, 1200],
    ["Hill", "Novel", 700, 420],
  ],
};

/** The fines of each month against those of the year before. */
export const MONTHS: Given = {
  compared: true,
  category: dimension("month", { label: "Month", type: "date" }),
  value: measure("fines", { label: "Fines", type: "decimal" }),
  rows: [
    ["2031-01-01", 937, 808],
    ["2031-02-01", 878, 864],
    ["2031-03-01", 1061, 1061],
    ["2031-04-01", 1155, 886],
    ["2031-05-01", 733, 797],
    ["2031-06-01", 554, 555],
  ],
};

/** From what a library has to what it lacks: what comes in, and what goes out below zero. */
export const BUDGET: Given = {
  category: dimension("step", { label: "Step" }),
  value: measure("amount", { label: "Amount" }),
  rows: [
    ["Members", 400],
    ["Grants", 250],
    ["Books", -300],
    ["Staff", -310],
    ["Rent", -50],
    ["Light", -20],
  ],
};

/** Twenty-four places, with half of them going up. */
export const MANY: Given = {
  compared: true,
  rows: Array.from({ length: 24 }, (_, at) => [
    `Branch number ${at + 1}`,
    900 + (at % 2 === 0 ? 1 : -1) * Math.round(400 / (at + 1)),
    900,
  ]),
};
export const RATE: Given = {
  compared: true,
  value: measure("late", { label: "Late", agg: "avg", type: "decimal", format: "percent" }),
  rows: [
    ["Central", 0.12, 0.1],
    ["Harbor", 0.09, 0.11],
  ],
  whole: [0.1, 0.095],
};

/** The texts of the bridge are only known inside what is drawn. */
export function Listen({ hear }: { readonly hear: (t: BridgeTranslate) => void }) {
  hear(useTranslations("widgets.bridge"));
  return null;
}

/** Where everything goes, without drawing it. */
export function laidOut(
  given: Given,
  [width, height]: readonly [number, number],
  options: object = {},
  { all, inside }: Opened = { all: false, inside: new Set() },
): Layout {
  const { reading, chosen, say: of } = saying(given, options, readOptions);
  const pathWith = (limit: number | null) =>
    pathOf(reading, {
      order: chosen.order,
      limit,
      subtotals: chosen.subtotals,
      nameOf: ({ name }) => String(name),
    });
  const heard: BridgeSayer[] = [];
  const path = pathWith(null);
  markup(<Listen hear={(t) => heard.push(bridgeSayer({ reading, path, chosen, of, write, t }))} />);
  const [say] = heard;
  if (!say) throw new Error("nothing was said");
  return layoutBridge({
    reading,
    chosen,
    say,
    pathWith,
    room: roomOf(width, height),
    unit: 4,
    open: all,
    inside,
  });
}

export const drawn = (
  given: Given,
  [width, height]: readonly [number, number],
  options: unknown = {},
  { starts, ...more }: Drawn & { readonly starts?: Opened } = {},
): string =>
  markup(
    <Bridged
      view={propsOf(given, options, more)}
      room={roomOf(width, height)}
      {...(starts ? { starts } : {})}
    />,
    more.language,
  );
/** What is read in each line of the table, in its order. */
export const linesIn = (html: string): readonly string[] =>
  [...html.matchAll(/<tr[^>]*data-line[^>]*>(.*?)<\/tr>/g)].map(([, line]) => textOf(line ?? ""));

/**
 * What is written over the drawing and where (ADR 0413): first the ones that go out the most, each
 * one where it covers neither another name nor the points. One there is no room for is not written:
 * it is in the list, and it is said on pointing at it.
 */
import type { Box, Frame, Mark } from "./frame";
import type { ScatterOptions } from "./options";
import { type Point, placing, type Reading } from "./read";
import type { Sayer } from "./say";

export type Anchor = "start" | "middle" | "end";

export interface Written {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly anchor: Anchor;
}
export interface Label extends Written {
  readonly mark: Mark;
  /** Beside the name; empty, none. */
  readonly figure: string;
  /** It goes out, or somebody asked for it: the others are only written when there are few. */
  readonly loud: boolean;
  /** The way from the point to its name, when it could not be beside it. */
  readonly thread: string | null;
  readonly box: Box;
}
export interface Labels {
  readonly labels: readonly Label[];
  /** What the drawing itself says: the expected, the middle ones, the corners and the groups. */
  readonly expected: Written | null;
  readonly middles: readonly Written[];
  readonly groups: readonly (Written & { readonly group: number })[];
  /** From which ones a line goes to what was expected of them. */
  readonly stems: readonly Mark[];
  /** What is taken by all that, for whoever has to go over the drawing without covering it. */
  readonly boxes: readonly Box[];
}

/** With these or fewer, all of them have their name. */
export const FEW = 14;
/** With more that go out, only those with a name are joined to what was expected of them. */
const ALL_STEMS = 15;
/** How many of those that go out keep what is written away from them. */
const KEPT_AWAY = 60;
const LETTER = { over: 11, under: 3 } as const;
const LONGEST = { small: 20, usual: 30 } as const;

const meets = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const holds = ([left, top, right, bottom]: Box, x: number, y: number, air = 0) =>
  x > left - air && x < right + air && y > top - air && y < bottom + air;
const clamp = (value: number, from: number, to: number) => Math.max(from, Math.min(to, value));
const startOf = (x: number, wide: number, anchor: Anchor) =>
  anchor === "start" ? x : anchor === "end" ? x - wide : x - wide / 2;
const round = (value: number) => Math.round(value * 10) / 10;

/** Where what was expected of a point is. */
export const expectedAt = (
  frame: Pick<Frame, "up" | "top" | "bottom">,
  point: Point,
  { yScale }: Pick<ScatterOptions, "yScale">,
): number =>
  clamp(frame.up(placing[yScale].to(point.expected ?? point.y)), frame.top, frame.bottom);

/** What goes beside the name of one that goes out: by how much, or the measure that takes it out. */
export function figureOf(reading: Reading, say: Sayer, { point, edge }: Mark): string {
  const sideways = edge === "left" || edge === "right";
  if (reading.kind === "follow" && point.gap !== null && (edge === null || sideways)) {
    return say.gap(point.gap);
  }
  if (sideways || (reading.kind === "center" && edge === null && point.by === "x")) {
    return say.x.of(point);
  }
  return say.y.of(point);
}

interface Spot extends Omit<Written, "text"> {
  readonly box: Box;
  readonly cost: number;
  readonly thread: string | null;
  readonly way: readonly (readonly [number, number])[];
}

export function labelsOf({
  reading,
  frame,
  chosen,
  say,
  loud,
  asked,
  searched,
  radius,
  heaped,
  small,
  widthOf,
}: {
  reading: Reading;
  frame: Frame;
  chosen: Pick<
    ScatterOptions,
    "labels" | "maxLabels" | "showStems" | "showLine" | "xScale" | "yScale"
  >;
  say: Sayer;
  /** Those that go out, from the farthest one. */
  loud: readonly Point[];
  /** The one that was chosen: its name goes before any other. */
  asked: number | null;
  /** Those that were looked for, if they are not too many. */
  searched: readonly number[];
  radius: number;
  /** There are so many at the same place that a name between them could not be told whose it is. */
  heaped: boolean;
  small: boolean;
  widthOf: (text: string) => number;
}): Labels {
  const { left, right, top, bottom, marks, lanes } = frame;
  const { kind, points, usual, typical, groups } = reading;
  const few = points.length <= FEW;
  const isLoud = new Set(loud.map(({ at }) => at));
  const markOf = (point: Point) => marks[point.at];
  const boxes: Box[] = [[0, 0, left + widthOf(say.y.heading), 20]];
  const stemsTaken: { readonly box: Box; readonly at: number }[] = [];

  const isTaken = (box: Box, own = -1): boolean =>
    box[0] < left + 2 ||
    box[2] > right - 2 ||
    box[1] < LETTER.under ||
    box[3] > bottom ||
    boxes.some((one) => meets(box, one)) ||
    stemsTaken.some((stem) => stem.at !== own && meets(box, stem.box));
  const write = (text: string, x: number, y: number, anchor: Anchor): Written & { box: Box } => {
    const wide = widthOf(text);
    const from = startOf(x, wide, anchor);
    return {
      text,
      x: round(x),
      y: round(y),
      anchor,
      box: [from - 2, y - LETTER.over, from + wide + 2, y + LETTER.under],
    };
  };
  const put = <T extends { readonly box: Box }>(one: T): T => {
    boxes.push(one.box);
    return one;
  };
  /** How many points something would cover. */
  const covered = (box: Box, own: Point | null, air: number) =>
    marks.reduce(
      (count, { point, x, y }) => count + (point !== own && holds(box, x, y, air) ? 1 : 0),
      0,
    );

  // With too few to say what is usual, the middle one of each measure is where the eye rests.
  const middles =
    kind === "few" && points.length > 2
      ? [
          put(
            write(
              say.t("middle", { value: say.y.value(typical.y) }),
              right - 6,
              frame.up(placing[chosen.yScale].to(typical.y)) - 5,
              "end",
            ),
          ),
          put(
            write(
              say.t("middle", { value: say.x.value(typical.x) }),
              frame.across(placing[chosen.xScale].to(typical.x)) + 5,
              top + LETTER.over,
              "start",
            ),
          ),
        ]
      : [];
  if (kind === "corners") {
    const wide = (right - left) / 2 - 12;
    for (const x of [left, right - wide]) {
      for (const y of [top, bottom - 20]) boxes.push([x, y, x + wide, y + 20]);
    }
  }

  const stemBox = (mark: Mark): Box => {
    const from = expectedAt(frame, mark.point, chosen);
    return [mark.x - 2, Math.min(from, mark.y), mark.x + 2, Math.max(from, mark.y)];
  };
  const withStems = chosen.showStems && kind === "follow";
  const canStem = ({ point }: Mark) => withStems && isLoud.has(point.at) && point.expected !== null;
  const loudMarks = loud.flatMap((point) => markOf(point) ?? []);
  const stems: Mark[] = loud.length <= ALL_STEMS ? loudMarks.filter(canStem) : [];
  for (const mark of stems) stemsTaken.push({ box: stemBox(mark), at: mark.point.at });
  for (const { x, y } of few ? marks : loudMarks.slice(0, KEPT_AWAY)) {
    boxes.push([x - 5, y - 5, x + 5, y + 5]);
  }

  const named: (Written & { group: number })[] = [];
  for (const { group, box } of usual) {
    const name = group === null ? undefined : groups[group]?.name;
    if (!box || group === null || name === undefined) continue;
    const wide = widthOf(name) + 2;
    const [from, to] = box.x.map((u) => clamp(frame.across(u), left, right)) as [number, number];
    const [low, high] = box.y.map((v) => clamp(frame.up(v), top, bottom)) as [number, number];
    const middle = clamp((from + to) / 2, left + wide / 2 + 3, right - wide / 2 - 3) - wide / 2;
    const spot = [
      [middle, high - 6],
      [to + 7, high + 12],
      [from - 7 - wide, high + 12],
      [middle, low + 14],
      [from - 7 - wide, (low + high) / 2],
      [to + 7, (low + high) / 2],
    ]
      .map(([x = 0, y = 0]) => write(name, x, y, "start"))
      .find((one) => !isTaken(one.box));
    if (spot) named.push({ ...put(spot), group });
  }

  const labels: Label[] = [];
  for (const [at, { name, figure, before }] of lanes) {
    const mark = marks[at];
    if (!mark) continue;
    const wide = widthOf(`${name} ${figure}`) + 8;
    const box: Box = [
      before ? mark.x - 9 - wide : mark.x - 7,
      mark.y - 7,
      before ? mark.x + 7 : mark.x + 9 + wide,
      mark.y + 8,
    ];
    boxes.push(box);
    labels.push({
      mark,
      text: name,
      figure,
      loud: true,
      thread: null,
      box,
      x: round(mark.x + (before ? -10 : 10)),
      y: round(mark.y + 4),
      anchor: before ? "end" : "start",
    });
  }

  const limit = small ? Math.ceil(chosen.maxLabels / 2) : chosen.maxLabels;
  const wanted = new Set<number>();
  const want = (list: readonly { readonly at: number }[]) => {
    for (const { at } of list) if (!lanes.has(at)) wanted.add(at);
  };
  if (asked !== null) want([{ at: asked }]);
  want(searched.map((at) => ({ at })));
  // One at a side is where it is only because it has a figure: it is always said which one it is.
  want(marks.filter(({ edge, point }) => edge && (!small || isLoud.has(point.at))).map(pointOf));
  if (chosen.labels !== "none") {
    want(loud.filter(({ at }) => !marks[at]?.edge).slice(0, limit));
    if (few) want(points);
  }

  const sought = new Set(searched);
  for (const at of wanted) {
    const mark = marks[at];
    if (!mark) continue;
    const { point, edge } = mark;
    const must = at === asked || sought.has(at);
    const isSaid = isLoud.has(at) || must;
    const sideways = edge === "left" || edge === "right";
    const figure =
      (chosen.labels === "both" || sideways) && isSaid && kind !== "few" && kind !== "none"
        ? figureOf(reading, say, mark)
        : sideways
          ? say.x.of(point)
          : "";
    const full = [...point.name];
    const whole = (most: number) =>
      full.length > most
        ? `${full
            .slice(0, most - 1)
            .join("")
            .trimEnd()}…`
        : point.name;
    const longest = whole(small ? LONGEST.small : LONGEST.usual);
    const tries: readonly (readonly [string, string])[] = [
      [longest, figure],
      ...(sideways
        ? ([
            [whole(18), ""],
            [whole(12), ""],
          ] as const)
        : []),
    ];
    for (const [text, beside] of tries) {
      const wide = widthOf(beside === "" ? text : `${text} ${beside}`) + 3;
      const spot = spotFor(mark, wide, { must, loudly: isSaid, sideways });
      if (!spot || (few && !isSaid && spot.cost > 2)) continue;
      boxes.push(spot.box);
      for (const [x, y] of spot.way) boxes.push([x - 1, y - 1, x + 1, y + 1]);
      if (canStem(mark) && !stems.includes(mark)) {
        stems.push(mark);
        stemsTaken.push({ box: stemBox(mark), at });
      }
      const { x, y, anchor, thread, box } = spot;
      labels.push({
        mark,
        text,
        figure: beside,
        loud: isSaid,
        thread,
        box,
        anchor,
        x: round(x),
        y: round(y),
      });
      break;
    }
  }

  function spotFor(
    { point, x, y, edge }: Mark,
    wide: number,
    { must, loudly, sideways }: { must: boolean; loudly: boolean; sideways: boolean },
  ): Spot | null {
    const air = radius + 5;
    const spotAt = (
      atX: number,
      atY: number,
      anchor: Anchor,
      more: Partial<Pick<Spot, "thread" | "way">> & { readonly cost: number; readonly tall?: Box },
    ): Spot => {
      const from = startOf(atX, wide, anchor);
      const box: Box = more.tall ?? [
        from - 3,
        atY - LETTER.over,
        from + wide + 2,
        atY + LETTER.under,
      ];
      return {
        x: atX,
        y: atY,
        anchor,
        box,
        thread: more.thread ?? null,
        way: more.way ?? [],
        cost: more.cost + covered(box, point, more.tall ? 0 : 2),
      };
    };
    const cheapest = (spots: readonly Spot[]): Spot | null =>
      spots.reduce<Spot | null>((best, one) => (best && best.cost <= one.cost ? best : one), null);

    if (sideways) {
      // Up and down the side, with a line to it when it is not in front of its point.
      const way = edge === "left" ? 1 : -1;
      const along = Array.from({ length: 41 }, (_, at) => {
        const moved = (at % 2 ? -1 : 1) * Math.ceil(at / 2) * 5;
        const away = Math.abs(moved) > 10;
        const thread = away
          ? `M${round(x)} ${round(y + Math.sign(moved) * 6)}V${round(y + moved)}H${round(x + way * 12)}`
          : null;
        return spotAt(x + way * (away ? 15 : 10), y + 4 + moved, way > 0 ? "start" : "end", {
          cost: at * 0.3,
          thread,
        });
      });
      return cheapest(along.filter(({ box }) => !isTaken(box, point.at)));
    }

    const middle = clamp(x, left + wide / 2 + 4, right - wide / 2 - 4);
    const beside = (
      [
        [x + air, y + 4, "start"],
        [x - air, y + 4, "end"],
        [x, y - air - 1, "middle"],
        [x, y + air + 10, "middle"],
        [x + air - 2, y - air + 1, "start"],
        [x + air - 2, y + air + 6, "start"],
        [x - air + 2, y - air + 1, "end"],
        [x - air + 2, y + air + 6, "end"],
        [middle, y - air - 1, "middle"],
        [middle, y + air + 10, "middle"],
      ] as const
    ).map(([atX, atY, anchor], at) => spotAt(atX, atY, anchor, { cost: at * 0.3 }));
    const near = cheapest(beside.filter(({ box }) => !isTaken(box, point.at)));
    if ((near && near.cost < 1) || !loudly || (heaped && !must)) return near;

    // With no room beside it, a bit farther and joined to it. Of one that was asked for, anywhere.
    const far: { readonly spot: Spot; readonly covers: number }[] = [];
    for (let distance = 20; distance <= (must ? 150 : 44); distance += 6) {
      for (const [ux, uy] of AWAY) {
        const [endX, endY] = [x + ux * distance, y + uy * distance];
        const anchor = ux > 0 ? "start" : "end";
        const from = startOf(endX + Math.sign(ux) * 3, wide, anchor);
        const tall: Box = [from - 3, endY - 7, from + wide + 2, endY + 7];
        if (isTaken(tall, point.at)) continue;
        const way = Array.from({ length: 6 }, (_, at): readonly [number, number] => {
          const part = (at + 1.6) / 7;
          return [x + (endX - x) * part, y + (endY - y) * part];
        });
        const crosses = way.some(([a, b]) =>
          boxes.some((box) => holds(box, a, b) && !holds(box, x, y)),
        );
        if (crosses) continue;
        const spot = spotAt(endX + Math.sign(ux) * 3, endY + 4, anchor, {
          cost: distance * 0.12,
          tall,
          way,
          thread: `M${round(x)} ${round(y)}L${round(endX)} ${round(endY)}`,
        });
        const covers = spot.cost - distance * 0.12;
        if (must || covers < 1.5) far.push({ spot, covers });
      }
    }
    const away = cheapest(far.map(({ spot }) => spot));
    if (away && !(near && away.cost > Math.floor(near.cost) - 0.2)) return away;
    if (near) return near;
    // One that was asked for is named even over something else, where it covers the least.
    return must
      ? cheapest(
          beside.map((spot) => ({
            ...spot,
            cost:
              (spot.box[0] < left || spot.box[2] > right || spot.box[3] > bottom ? 99 : 0) +
              boxes.filter((box) => meets(spot.box, box)).length,
          })),
        )
      : null;
  }

  let expected: Written | null = null;
  const all = usual.find(({ group }) => group === null)?.follow;
  if (all && chosen.showLine) {
    const text = say.t("expected");
    const wide = widthOf(text);
    const room = right - left - wide - 16;
    const spots = Array.from({ length: 24 }, (_, at) => left + 8 + (room * at) / 23).flatMap(
      (x) => {
        const ends = [x, x + wide].map((one) => frame.up(all.at(frame.back(one))));
        const leans = Math.abs((ends[0] ?? 0) - (ends[1] ?? 0)) * 0.08;
        // Beside its line, or out of the band when there the points do not let it be read.
        const band = [all.high, all.low].map((away) => frame.up(away) - frame.up(0));
        return [
          { y: Math.min(...ends) - 5, more: 0 },
          { y: Math.max(...ends) + 13, more: 0 },
          { y: Math.min(...ends) + (band[0] ?? 0) - 5, more: 1 },
          { y: Math.max(...ends) + (band[1] ?? 0) + 13, more: 1 },
        ].map(({ y, more }) => {
          const one = write(text, x, y, "start");
          // Next to one at the edge it would read as its name.
          const names = marks.some(({ edge, x: at, y: on }) => edge && holds(one.box, at, on, 16));
          return { one, cost: leans + more + covered(one.box, null, 1) + (names ? 9 : 0) };
        });
      },
    );
    const best = spots
      .filter(({ one }) => one.box[1] > top && one.box[3] < bottom && !isTaken(one.box))
      .sort((a, b) => a.cost - b.cost)[0];
    if (best && best.cost < 3) expected = put(best.one);
  }

  return { labels, expected, middles, groups: named, stems, boxes };
}

const pointOf = ({ point }: Mark) => point;

const AWAY = [
  [1, 0.5],
  [-1, 0.5],
  [1, -0.5],
  [-1, -0.5],
  [0.4, 1],
  [-0.4, 1],
  [0.4, -1],
  [-0.4, -1],
  [1, 0],
  [-1, 0],
] as const;

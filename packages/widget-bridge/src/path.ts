/**
 * The way from one figure to another (ADR 0443): each cause starts where the one before it ended, and
 * the last one ends at the figure of now. With nothing to compare with, the steps add up from zero.
 * What does not fit is gathered with what it adds and what it takes apart: a single net would hide two
 * large movements that go against each other.
 */
import { decimalsIn, toDecimals } from "@mixto/widgets-kit/columns";
import {
  type Amount,
  addUp,
  changeOf,
  type Inner,
  leftOf,
  type Part,
  type Reading,
} from "@mixto/widgets-kit/parts/reading";
import type { BridgeOrder } from "./options";

interface Stretch {
  readonly key: string;
  readonly from: number;
  readonly to: number;
  readonly delta: number;
}

/** What is inside a cause. Without `one`, it is what the rows that arrived do not say of it. */
export interface Inside extends Stretch {
  readonly one: Inner | null;
}
export interface Cause extends Stretch {
  readonly kind: "cause";
  readonly part: Part;
  /** It is among what weighs the most of its side, and it is not small beside the other one. */
  readonly strong: boolean;
  readonly inside: readonly Inside[];
}
export interface Gathered extends Stretch {
  readonly kind: "gathered";
  readonly part: Part;
  readonly up: number;
  readonly down: number;
  /** The ones it gathers can be seen: what the source had already gathered has no names. */
  readonly opens: boolean;
}
export interface Subtotal extends Stretch {
  readonly kind: "subtotal";
  readonly name: string;
  /** How many steps are folded in it. */
  readonly folded: number;
}
export type Step = Cause | Gathered | Subtotal;

export interface Path {
  /** It goes from what there was before; if not, its steps add up from zero. */
  readonly compares: boolean;
  readonly start: Amount;
  readonly end: Amount;
  readonly steps: readonly Step[];
  /** Everything that adds and everything that takes, whether it is seen on its own or not. */
  readonly up: number;
  readonly down: number;
}

/** A name somebody gave to what there is after a step. */
export interface SubtotalChoice {
  /** The value of the step, as it comes in the data. */
  readonly after: string;
  readonly name: string;
}

const amount = (value: number): Amount => ({ raw: value, value });
const sum = (numbers: readonly number[]): number => addUp(numbers.map(amount)).value ?? 0;
const plus = (at: number, delta: number): number => toDecimals(at + delta, decimalsIn([at, delta]));

/** Whether its parts already go one after another: dates, or an order its model says. */
export const isInOrder = ({ category }: Pick<Reading, "category">): boolean =>
  isDated({ category }) || category?.ordered !== undefined;
export const isDated = ({ category }: Pick<Reading, "category">): boolean =>
  category?.type === "date" || category?.type === "datetime";

/**
 * When nobody has chosen an order: what has its own goes in it, steps go as they come, and causes by
 * how much they weigh.
 */
export const orderOf = (reading: Reading, order: BridgeOrder): Exclude<BridgeOrder, "auto"> => {
  if (order !== "auto") return order;
  if (isInOrder(reading)) return "name";
  return reading.compares ? "size" : "given";
};

/** How close to the largest of its side, and how large beside that of the other, to weigh. */
const NEAR = 0.75;
const BESIDE = 1 / 3;

interface Loose {
  readonly part: Part;
  readonly delta: number;
  readonly inside: readonly (readonly [Inner | null, number])[];
}
interface Mark {
  readonly name: string;
  readonly folds: readonly Loose[];
}
type Item = Loose | Mark;
const isMark = (item: Item): item is Mark => "folds" in item;

/** What each one moved: its change or, without anything to compare with, what it is. */
function looseOf(reading: Reading): readonly Loose[] {
  const { arrived, compares } = reading;
  const moved = (one: Pick<Part, "now" | "before">) =>
    compares ? (changeOf(one) ?? 0) : (one.now.value ?? 0);
  const dated = isDated(reading);
  return [...arrived.parts, ...(arrived.gone ? [arrived.gone] : [])]
    .filter(({ now, before }) => dated || (now.value ?? 0) !== 0 || (before.value ?? 0) !== 0)
    .map((part) => {
      const delta = moved(part);
      const own = arrived.inner
        .filter(({ of }) => of === part.key)
        .map((one) => [one, moved(one)] as const)
        .filter(([, value]) => value !== 0)
        .sort(([, a], [, b]) => Math.abs(b) - Math.abs(a));
      // What was inside and is not any more, or what the source cut: the way still ends at its place.
      const left =
        own.length === 0
          ? 0
          : (leftOf(
              amount(delta),
              own.map(([, value]) => amount(value)),
            ).value ?? 0);
      return { part, delta, inside: left === 0 ? own : [...own, [null, left] as const] };
    });
}

function inOrder(
  causes: readonly Loose[],
  way: Exclude<BridgeOrder, "auto">,
  nameOf: (part: Part) => string,
): readonly Loose[] {
  if (way === "given") return causes;
  const ways: Readonly<Record<typeof way, (a: Loose, b: Loose) => number>> = {
    size: (a, b) => Math.abs(b.delta) - Math.abs(a.delta),
    up: (a, b) => b.delta - a.delta,
    down: (a, b) => a.delta - b.delta,
    name: ({ part: a }, { part: b }) =>
      a.goes === undefined || b.goes === undefined
        ? nameOf(a).localeCompare(nameOf(b))
        : a.goes - b.goes,
  };
  return [...causes].sort(ways[way]);
}

/** The largest ones stay, in the order they had, and the rest go in one. */
function gather(causes: readonly Loose[], room: number) {
  const largest = new Set(
    [...causes]
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, Math.max(1, room - 1)),
  );
  return {
    kept: causes.filter((one) => largest.has(one)),
    hidden: causes.filter((one) => !largest.has(one)),
  };
}

const upOf = (deltas: readonly number[]) => sum(deltas.filter((delta) => delta > 0));
const downOf = (deltas: readonly number[]) => sum(deltas.filter((delta) => delta < 0));

/**
 * `limit`: how many lines there are for the steps; `null`, all of them are seen. What goes before a
 * subtotal is folded in it first, and only then the smallest ones go together.
 */
export function pathOf(
  reading: Reading,
  {
    order,
    limit,
    subtotals,
    nameOf,
  }: {
    order: BridgeOrder;
    limit: number | null;
    subtotals: readonly SubtotalChoice[];
    nameOf: (part: Part) => string;
  },
): Path {
  const { compares } = reading;
  const { whole } = reading.arrived;
  const way = orderOf(reading, order);
  const causes = inOrder(looseOf(reading), way, nameOf);
  const engine = reading.arrived.rest;
  const engineDelta = engine
    ? compares
      ? (changeOf(engine) ?? 0)
      : (engine.now.value ?? 0)
    : null;
  // What there is after a step is only known by who put the steps in their order.
  const inTurn = way === "given" || (order === "auto" && isInOrder(reading));
  const named = !compares && inTurn ? subtotals.filter(({ name }) => name !== "") : [];
  let items: readonly Item[] = causes.flatMap((one): readonly Item[] => [
    one,
    ...named
      .filter(({ after }) => after === String(one.part.name))
      .map(({ name }) => ({ name, folds: [] })),
  ]);
  const count = () => items.length + (engine ? 1 : 0);
  const tight = limit !== null && count() > limit;
  const last = items.findLastIndex(isMark);
  if (tight && last > 0) {
    let segment: Loose[] = [];
    const folded = items.slice(0, last + 1).flatMap((item) => {
      if (!isMark(item)) {
        segment.push(item);
        return [];
      }
      const folds = segment;
      segment = [];
      return [{ ...item, folds }];
    });
    items = [...folded, ...items.slice(last + 1)];
  }
  let hidden: readonly Loose[] = [];
  if (limit !== null && count() > limit) {
    const marks = items.filter(isMark);
    const found = gather(
      items.filter((item): item is Loose => !isMark(item)),
      Math.max(2, limit - marks.length),
    );
    hidden = found.hidden;
    items = [...marks, ...found.kept];
  }

  const start = compares ? whole.before : amount(0);
  let at = start.value ?? 0;
  const seen = items.filter((item): item is Loose => !isMark(item)).map(({ delta }) => delta);
  const [most, least] = [Math.max(0, ...seen), Math.min(0, ...seen)];
  const isStrong = (delta: number) => {
    const size = Math.abs(delta);
    const own = delta > 0 ? most : -least;
    return size > 0 && size >= NEAR * own && size >= BESIDE * Math.max(most, -least);
  };
  const steps = items.map((item, place): Step => {
    if (isMark(item)) {
      at = plus(at, sum(item.folds.map(({ delta }) => delta)));
      const { name, folds } = item;
      const key = `subtotal ${place} ${name}`;
      return { kind: "subtotal", key, name, folded: folds.length, from: 0, to: at, delta: at };
    }
    const { part, delta } = item;
    const from = at;
    let within = from;
    const inside = item.inside.map(([one, moved]): Inside => {
      const before = within;
      within = plus(within, moved);
      const key = one?.key ?? `${part.key} rest`;
      return { one, key, from: before, to: within, delta: moved };
    });
    at = plus(at, delta);
    return {
      kind: "cause",
      key: part.key,
      part,
      delta,
      from,
      to: at,
      strong: isStrong(delta),
      inside,
    };
  });
  if (hidden.length > 0 || engine) {
    const deltas = [
      ...hidden.map(({ delta }) => delta),
      ...(engineDelta === null ? [] : [engineDelta]),
    ];
    const all = [...hidden.map(({ part }) => part), ...(engine ? [engine] : [])];
    const delta = sum(deltas);
    steps.push({
      kind: "gathered",
      key: "rest",
      part: {
        key: "rest",
        name: null,
        kind: "rest",
        now: addUp(all.map(({ now }) => now)),
        before: addUp(all.map(({ before }) => before)),
        row: null,
        count: hidden.length + (engine?.count ?? 0),
        place: causes.length,
      },
      from: at,
      to: plus(at, delta),
      delta,
      up: upOf(deltas),
      down: downOf(deltas),
      opens: hidden.length > 0,
    });
    at = plus(at, delta);
  }
  const every = [
    ...causes.map(({ delta }) => delta),
    ...(engineDelta === null ? [] : [engineDelta]),
  ];
  return {
    compares,
    start,
    end: compares ? whole.now : amount(at),
    steps,
    up: upOf(every),
    down: downOf(every),
  };
}

/** Everywhere the way goes through, also inside each cause. */
export const levelsOf = ({ start, end, steps }: Path): readonly number[] => [
  start.value ?? 0,
  end.value ?? 0,
  ...steps.flatMap((step) => [
    step.from,
    step.to,
    ...(step.kind === "gathered" ? [step.from + step.up] : []),
    ...(step.kind === "cause" ? step.inside.map(({ to }) => to) : []),
  ]),
];

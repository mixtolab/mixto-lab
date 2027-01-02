/**
 * What the treemap draws, read from the result. With one field in the slot, each row is a
 * rectangle; with two, the first is the group and the second, the part inside it. Only what is
 * greater than zero has area: a row without a value or at zero is not drawn and is counted in
 * `skipped`. One below zero is not drawn either, but it is in the figure of its group and in that of
 * the whole, and then no rectangle has a share. What goes past the cap of rectangles is gathered into one, «Otros», with the «rest» the shape engine already brings.
 *
 * When the rows do not add up to their whole (an average, a person counted twice), no rectangle has a
 * share, each group says the figure the source gave of it, and what goes past the cap is counted in
 * `over`: nobody knows its figure (ADR 0403).
 */
import type { WidgetColumn, WidgetData } from "@mixto/widgets";
import { toNumber } from "@mixto/widgets-kit/numbers";
import {
  capParts,
  cell,
  gatheredIn,
  partKey,
  positive,
  slotColumn,
  slotSize,
} from "@mixto/widgets-kit/parts";
import { wholeOf, wholesBy } from "@mixto/widgets-kit/wholes";

export interface Leaf {
  readonly name: unknown;
  readonly value: number;
  /** It is «Otros». */
  readonly rest: boolean;
  /** The row of `main.rows` it draws (ADR 0205); «Otros» gathers several and has none. */
  readonly row: number | null;
}

export interface Group {
  /**
   * The value of the group dimension. With a single level, or in the «Otros» group, it is not used.
   */
  readonly name: unknown;
  /** The area it takes: that of its parts. */
  readonly value: number;
  /**
   * The figure of the group, when its drawn parts do not add up to it; `null` if it is not known.
   */
  readonly told?: unknown;
  readonly rest: boolean;
  readonly leaves: readonly Leaf[];
}

export interface TreemapModel {
  readonly levels: 1 | 2;
  /** The group column; only with two levels. */
  readonly groupColumn: WidgetColumn | undefined;
  readonly itemColumn: WidgetColumn | undefined;
  readonly valueColumn: WidgetColumn | undefined;
  /** The drawn parts add up to the whole: each one has a share of it. */
  readonly adds: boolean;
  /** The figure of all of them, when those drawn do not add up to it; `null` if it is not known. */
  readonly whole: unknown;
  /** The parts past the cap that are not drawn, because nothing tells their figure together. */
  readonly over: number;
  /** In the order each group appears. With one level there is a single group, without name. */
  readonly groups: readonly Group[];
  /** Rows that are not drawn and change nothing: without a value or at zero. */
  readonly skipped: number;
  /** What is below zero and is in the whole without being drawn: how many, and how much. */
  readonly below: { readonly count: number; readonly value: number };
}

interface Part {
  readonly group: unknown;
  readonly name: unknown;
  readonly value: number;
  readonly row: number;
}

export function readTreemap(data: WidgetData, maxItems: number): TreemapModel {
  const { main } = data;
  const source = wholeOf(data, "whole", "value");
  const told = source.adds ? null : wholesBy(data, "groups", "value", "category");
  const levels = slotSize(main, "category") >= 2 ? 2 : 1;
  const group = levels === 2 ? slotColumn(main, "category", 0) : null;
  const item = slotColumn(main, "category", levels === 2 ? 1 : 0);
  const value = slotColumn(main, "value");
  const own: Part[] = [];
  const rest: Part[] = [];
  let skipped = 0;
  let drawn = 0;
  /** What each group has below zero, of something that is added up. */
  const below = new Map<string, number[]>();
  main.rows.forEach((row, index) => {
    const size = positive(cell(row, value));
    if (size === null) {
      const number = toNumber(cell(row, value)) ?? 0;
      if (number < 0 && source.adds) {
        const key = partKey(group ? cell(row, group) : null);
        below.set(key, [...(below.get(key) ?? []), number]);
      } else {
        skipped += 1;
      }
      return;
    }
    drawn += size;
    const part = {
      group: group ? cell(row, group) : null,
      name: cell(row, item),
      value: size,
      row: index,
    };
    (index === main.restRow ? rest : own).push(part);
  });
  const total = (values: readonly number[]) => values.reduce((sum, one) => sum + one, 0);
  const taken = [...below.values()].flat();
  /** What is drawn adds up to the whole only if nothing is taken off it. */
  const adds = source.adds && taken.length === 0;
  const capped = capParts(own, maxItems, rest.length > 0);
  const merged = [...capped.over, ...rest];
  // The engine's «rest» alone brings its own figure; gathered here with others, nobody knows it.
  const unknown = !source.adds && merged.length > 1;
  const leaf = (part: Part): Leaf => ({
    name: part.name,
    value: part.value,
    rest: false,
    row: part.row,
  });
  const byGroup = new Map<string, { name: unknown; leaves: Leaf[] }>();
  for (const part of capped.kept) {
    const key = partKey(part.group);
    const found = byGroup.get(key) ?? { name: part.group, leaves: [] };
    found.leaves.push(leaf(part));
    byGroup.set(key, found);
  }
  const groups: Group[] = [...byGroup.entries()].map(([key, { name, leaves }]) => {
    const sum = leaves.reduce((all, one) => all + one.value, 0);
    const own = told ? (told.get(key) ?? null) : sum + total(below.get(key) ?? []);
    return {
      name,
      value: sum,
      ...(adds || levels === 1 ? {} : { told: own }),
      rest: false,
      leaves,
    };
  });
  if (merged.length > 0 && !unknown) {
    const sum = merged.reduce((all, part) => all + part.value, 0);
    const others: Leaf = {
      name: null,
      value: sum,
      rest: true,
      row: null,
    };
    const last = groups[groups.length - 1];
    // With one level «Otros» is one more rectangle; with two, a group of its own at the end.
    if (levels === 1 && last) {
      groups[groups.length - 1] = {
        ...last,
        value: last.value + sum,
        leaves: [...last.leaves, others],
      };
    } else {
      groups.push({ name: null, value: sum, rest: true, leaves: [others] });
    }
  }
  return {
    levels,
    groupColumn: group?.column,
    itemColumn: item.column,
    valueColumn: value.column,
    adds,
    whole: adds ? null : source.adds ? drawn + total(taken) : (source.figure ?? null),
    over: unknown ? capped.over.length + (rest.length > 0 ? gatheredIn(main) : 0) : 0,
    groups,
    skipped,
    below: { count: taken.length, value: total(taken) },
  };
}

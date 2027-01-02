/**
 * What the treemap draws, read from the result. With one field in the slot, each row is a
 * rectangle; with two, the first is the group and the second, the part inside it. Only what is
 * greater than zero has area: the rest is not drawn and is counted in `skipped`. What goes past the
 * cap of rectangles is gathered into one, «Otros», with the «rest» the shape engine already brings.
 *
 * When the rows do not add up to their whole (an average, a person counted twice), no rectangle has a
 * share, each group says the figure the source gave of it, and what goes past the cap is counted in
 * `over`: nobody knows its figure (ADR 0403).
 */
import type { WidgetColumn, WidgetData } from "@mixto/widgets";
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
   * What the source says of the group, when its parts do not add up to it; `null` if it is not known.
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
  /** The parts add up to the whole: each one has a share of it. */
  readonly adds: boolean;
  /** What the source says of all of them, when they do not add up to it; `null` if it is not known. */
  readonly whole: unknown;
  /** The parts past the cap that are not drawn, because nothing tells their figure together. */
  readonly over: number;
  /** In the order each group appears. With one level there is a single group, without name. */
  readonly groups: readonly Group[];
  /** Rows that are not drawn: without a value, at zero or negative. */
  readonly skipped: number;
}

interface Part {
  readonly group: unknown;
  readonly name: unknown;
  readonly value: number;
  readonly row: number;
}

export function readTreemap(data: WidgetData, maxItems: number): TreemapModel {
  const { main } = data;
  const { adds, figure } = wholeOf(data, "whole", "value");
  const told = adds ? null : wholesBy(data, "groups", "value", "category");
  const levels = slotSize(main, "category") >= 2 ? 2 : 1;
  const group = levels === 2 ? slotColumn(main, "category", 0) : null;
  const item = slotColumn(main, "category", levels === 2 ? 1 : 0);
  const value = slotColumn(main, "value");
  const own: Part[] = [];
  const rest: Part[] = [];
  let skipped = 0;
  main.rows.forEach((row, index) => {
    const size = positive(cell(row, value));
    if (size === null) {
      skipped += 1;
      return;
    }
    const part = {
      group: group ? cell(row, group) : null,
      name: cell(row, item),
      value: size,
      row: index,
    };
    (index === main.restRow ? rest : own).push(part);
  });
  const capped = capParts(own, maxItems, rest.length > 0);
  const merged = [...capped.over, ...rest];
  // The engine's «rest» alone brings its own figure; gathered here with others, nobody knows it.
  const unknown = !adds && merged.length > 1;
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
    const figure = told && levels === 2 ? { told: told.get(key) ?? null } : {};
    return { name, value: sum, ...figure, rest: false, leaves };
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
    whole: figure ?? null,
    over: unknown ? capped.over.length + (rest.length > 0 ? gatheredIn(main) : 0) : 0,
    groups,
    skipped,
  };
}

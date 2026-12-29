/**
 * What the treemap draws, read from the result. With one field in the slot, each row is a
 * rectangle; with two, the first is the group and the second, the part inside it. Only what is
 * greater than zero has area: the rest is not drawn and is counted in `skipped`. What goes past the
 * cap of rectangles is gathered into one, «Otros», with the «rest» the shape engine already brings.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { capParts, cell, partKey, positive, slotColumn, slotSize } from "@mixto/widgets-kit/parts";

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
  readonly value: number;
  readonly rest: boolean;
  readonly leaves: readonly Leaf[];
}

export interface TreemapModel {
  readonly levels: 1 | 2;
  /** The group column; only with two levels. */
  readonly groupColumn: WidgetColumn | undefined;
  readonly itemColumn: WidgetColumn | undefined;
  readonly valueColumn: WidgetColumn | undefined;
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

export function readTreemap(main: WidgetResult, maxItems: number): TreemapModel {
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
  const groups: Group[] = [...byGroup.values()].map(({ name, leaves }) => {
    const sum = leaves.reduce((all, one) => all + one.value, 0);
    return { name, value: sum, rest: false, leaves };
  });
  if (merged.length > 0) {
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
    groups,
    skipped,
  };
}

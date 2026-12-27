/**
 * Lo que el árbol de rectángulos dibuja, leído del resultado. Con un campo en la ranura, cada fila
 * es un rectángulo; con dos, el primero es el grupo y el segundo, la parte dentro de él. Solo
 * tiene área lo mayor que cero: lo demás no se dibuja y se cuenta en `skipped`. Lo que pasa del
 * tope de rectángulos se junta en uno, «Otros», con el «resto» que ya traiga el motor de forma.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { capParts, cell, partKey, positive, slotColumn, slotSize } from "@mixto/widgets-kit/parts";

export interface Leaf {
  readonly name: unknown;
  readonly value: number;
  /** Es «Otros». */
  readonly rest: boolean;
  /** La fila de `main.rows` que dibuja (ADR 0205); «Otros» junta varias y no tiene. */
  readonly row: number | null;
}

export interface Group {
  /** El valor de la dimensión del grupo. Con un solo nivel, o en el grupo de «Otros», no se usa. */
  readonly name: unknown;
  readonly value: number;
  readonly rest: boolean;
  readonly leaves: readonly Leaf[];
}

export interface TreemapModel {
  readonly levels: 1 | 2;
  /** La columna del grupo; solo con dos niveles. */
  readonly groupColumn: WidgetColumn | undefined;
  readonly itemColumn: WidgetColumn | undefined;
  readonly valueColumn: WidgetColumn | undefined;
  /** En el orden en que aparece cada grupo. Con un nivel hay un solo grupo, sin nombre. */
  readonly groups: readonly Group[];
  /** Filas que no se dibujan: sin valor, en cero o negativas. */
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
    // Con un nivel «Otros» es un rectángulo más; con dos, un grupo propio al final.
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

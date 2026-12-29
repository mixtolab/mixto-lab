import type { WidgetColumn } from "@mixto/widgets";

/**
 * The name of a part of a widget (an indicator of the row, a series, a column): in muted `body`,
 * like the Tinta mockup (ADR 0173, design rule 4). It is always read whole: if it does not fit on
 * its line it breaks into another, also inside a long word (a column name without spaces). It is
 * never cut with an ellipsis, which leaves the rest with no way of being read (ADR 0184).
 */
export const PART_NAME = "min-w-0 break-words text-body text-muted-foreground";

/**
 * What a column is called for whoever looks: the label the person gave it in the dataset, which
 * arrives with the column like the format. Without a label, what is passed in `fallback` (a neutral
 * language key, or `null` where nothing is drawn). Never `name`, which is the technical name of the
 * source (ADR 0193, «El nombre de una columna»).
 */
export function columnLabel<Fallback extends string | null>(
  column: WidgetColumn | null | undefined,
  fallback: Fallback,
): string | Fallback {
  const label = column?.label;
  return label === undefined || label === "" ? fallback : label;
}

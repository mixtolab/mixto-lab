/**
 * The treemap chart option, built with what the model read. It only says data, layout and what each
 * rectangle says (`labelShows`, ADR 0204): colors, font and how each value is written are set by
 * the layer (ADR 0194). Only a leaf declares its row (`row`, ADR 0205): a group is not a row, and
 * its click must not come out the same as that of its first leaf. `nodeClick` is off: the click
 * chooses, it does not zoom.
 */
import type { ChartOption } from "@mixto/charts";
import type { ValueFormat } from "@mixto/core/format";
import { toNumber } from "@mixto/widgets-kit/numbers";
import type { TreemapModel } from "./model";
import type { Labels } from "./options";

/**
 * The already written names: that of each group and that of each rectangle, in the model's order.
 */
export interface TreemapNames {
  readonly groups: readonly string[];
  readonly leaves: readonly (readonly string[])[];
}

/**
 * What the series is called: `label`, the label of the value column, or `null` if it has none; and
 * `value`, the neutral key the tooltip says in its place. With two levels, the library puts a
 * header on the root with the series name: the label goes, and without a label no header goes (nor
 * an empty band). The column's technical name is never drawn (ADR 0193).
 */
export interface TreemapSeriesName {
  readonly label: string | null;
  readonly value: string;
}

export function treemapOption(
  model: TreemapModel,
  names: TreemapNames,
  seriesName: TreemapSeriesName,
  labels: Labels,
  valueFormat: ValueFormat | null,
): ChartOption {
  // What is not added up says its figure apart from its area, and the rectangle around all of them
  // says the one of the source instead of the sum the library makes (ADR 0403).
  const sized = (area: number, figure: unknown) => (model.adds ? area : [area, toNumber(figure)]);
  const leavesOf = (index: number) =>
    (model.groups[index]?.leaves ?? []).map((leaf, at) => ({
      name: names.leaves[index]?.[at] ?? "",
      value: sized(leaf.value, leaf.value),
      ...(leaf.row === null ? {} : { row: leaf.row }),
    }));
  const data =
    model.levels === 1
      ? leavesOf(0)
      : model.groups.map((group, index) =>
          // «Otros» is a loose rectangle at the end: it is not a group with parts to name.
          group.rest
            ? { name: names.groups[index] ?? "", value: sized(group.value, group.value) }
            : {
                name: names.groups[index] ?? "",
                value: sized(group.value, group.told),
                children: leavesOf(index),
              },
        );
  return {
    tooltip: { trigger: "item" },
    series: [
      {
        type: "treemap",
        name: seriesName.label ?? seriesName.value,
        labelShows: labels,
        ...(model.adds ? {} : { wholeValue: toNumber(model.whole) }),
        breadcrumb: { show: false },
        roam: false,
        nodeClick: false,
        ...(model.levels === 2 ? { upperLabel: { show: true } } : {}),
        ...(model.levels === 2 && seriesName.label === null
          ? { levels: [{ upperLabel: { show: false } }, {}] }
          : {}),
        ...(valueFormat ? { valueFormat } : {}),
        data,
      },
    ],
  };
}

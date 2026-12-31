/**
 * What keeps a line apart from the bars it goes over (`halo` of a line, ADR 0361): the same line
 * under it, wider and of the color of the ground. Over a bar in full color, a line of another color
 * with nothing around is lost where the two meet.
 *
 * It is one more series of the library so that it moves, curves and is uncovered like its own. It
 * is not painted by the palette, does not answer the pointer and is not said to a screen reader.
 */
import { chartScale } from "@mixto/core";
import { UNSPOKEN } from "./declared";

type Dict = Record<string, unknown>;

/** What is seen of it at each side of the line. */
const RING = 2;
/** Over the bars, that go at 2, and under the lines, at 3. */
const BETWEEN = 2.5;

export const halosOf = (
  given: readonly Readonly<Dict>[],
  drawn: readonly Dict[],
  ground: string,
): Dict[] =>
  drawn.flatMap((line, at) => {
    // Points on stems join nothing: under them there is no line to keep apart.
    if (given[at]?.halo !== true || given[at]?.stems === true) return [];
    const { width = chartScale.lineWidth } = (line.lineStyle ?? {}) as { width?: number };
    const { type, data, smooth, smoothMonotone, xAxisIndex, yAxisIndex } = line;
    return [
      {
        ...Object.fromEntries(
          Object.entries({ type, data, smooth, smoothMonotone, xAxisIndex, yAxisIndex }).filter(
            ([, value]) => value !== undefined,
          ),
        ),
        lineStyle: { color: ground, width: width + 2 * RING },
        z: BETWEEN,
        showSymbol: false,
        silent: true,
        emphasis: { disabled: true },
        tooltip: { show: false },
        [UNSPOKEN]: true,
      },
    ];
  });

/**
 * A highlighted line keeps its color. For the stroke and area of a line the library lightens the
 * series color on its own, and a theme cannot tell it which it is: each series has its own. Here it
 * is delivered, before drawing, the color it assigned to each series itself, so its handout of the
 * palette is not repeated (ADR 0142). The highlight is still seen in the thickness.
 */

/** What is used of the library's model. */
export interface LineModels {
  eachSeriesByType(
    type: "line",
    each: (series: {
      option: { emphasis?: { lineStyle?: object; areaStyle?: object } };
      getData(): { getVisual(key: "style"): { stroke?: unknown; fill?: unknown } };
    }) => void,
  ): void;
}

export function keepLineColors(models: LineModels): void {
  models.eachSeriesByType("line", (series) => {
    const style = series.getData().getVisual("style");
    const color = style.stroke ?? style.fill;
    const emphasis = series.option.emphasis;
    // A new object at each level: the one there may be the theme's own, which all share.
    series.option.emphasis = {
      ...emphasis,
      lineStyle: { ...emphasis?.lineStyle, color },
      areaStyle: { ...emphasis?.areaStyle, color },
    };
  });
}

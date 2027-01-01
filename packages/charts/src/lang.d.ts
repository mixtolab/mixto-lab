declare module "echarts/i18n/langES-obj.js" {
  const lang: Parameters<typeof import("echarts/core").registerLocale>[1];
  export default lang;
}

declare module "echarts/lib/component/tooltip/TooltipRichContent.js" {
  interface RichContent {
    _zr: { getWidth(): number | undefined };
    el?: {
      setStyle(key: "fontFamily" | "fontSize" | "text", value: unknown): void;
      /** With its padding, and without its border or its shadow. */
      getBoundingRect(): { width: number };
      /** If true, the element does not receive the cursor or touch. */
      silent: boolean;
    };
    setContent(
      content: unknown,
      markup: { richTextStyles: Record<string, Record<string, unknown>> },
      tooltipModel: { get(path: readonly string[]): unknown },
      ...rest: unknown[]
    ): void;
  }
  const TooltipRichContent: { prototype: RichContent };
  export default TooltipRichContent;
}

declare module "echarts/lib/scale/Time.js" {
  interface TimeTick {
    value: number;
    time?: { level: number; upperTimeUnit: string; lowerTimeUnit: string };
    notNice?: boolean;
  }
  interface TimeScaleInstance {
    _useUTC: unknown;
    _interval: number;
    _approxInterval: number;
    getExtent(): [number, number];
    getTicks(options?: unknown): TimeTick[];
  }
  const TimeScale: { prototype: TimeScaleInstance };
  export default TimeScale;
}

declare module "echarts/lib/util/number.js" {
  export function parseDate(value: string | number | Date): Date;
}

declare module "echarts/lib/chart/bar/install.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/chart/boxplot/install.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/chart/funnel/install.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/chart/heatmap/install.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/chart/line/install.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/chart/pie/install.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/chart/radar/install.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/chart/sankey/install.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/chart/scatter/install.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/chart/tree/install.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/chart/treemap/install.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/component/dataZoom/installDataZoomInside.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/component/legend/installLegendPlain.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/component/marker/installMarkArea.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/component/marker/installMarkLine.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/component/marker/installMarkPoint.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/component/radar/install.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/component/visualMap/installVisualMapContinuous.js" {
  export const install: (registers: unknown) => void;
}

declare module "echarts/lib/component/aria/install.js" {
  export const install: Extract<
    Parameters<typeof import("echarts/core").use>[0],
    (...args: never) => unknown
  >;
}

declare module "echarts/lib/component/grid/install.js" {
  export const install: Extract<
    Parameters<typeof import("echarts/core").use>[0],
    (...args: never) => unknown
  >;
}

declare module "echarts/lib/component/tooltip/install.js" {
  export const install: Extract<
    Parameters<typeof import("echarts/core").use>[0],
    (...args: never) => unknown
  >;
}

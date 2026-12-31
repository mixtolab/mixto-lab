declare module "echarts/i18n/langES-obj.js" {
  const lang: Parameters<typeof import("echarts/core").registerLocale>[1];
  export default lang;
}

declare module "echarts/lib/component/tooltip/TooltipRichContent.js" {
  interface RichContent {
    el?: {
      setStyle(key: "fontFamily" | "fontSize", value: unknown): void;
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

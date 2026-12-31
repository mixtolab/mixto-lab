"use client";

/**
 * A chart on the screen, for the app and for the widgets (ADR 0194). It is the only React piece on
 * top of the chart layer (`@mixto/charts`, ADR 0142): it builds the chart, redraws it when the
 * theme or the size of its box changes and releases it on leaving.
 *
 * - `ChartCanvas` is the box with the drawing. It receives data and layout in `option`, which is
 *   built once per data change (`useMemo`); colors and font are set by the layer with the active
 *   theme. Its `className` has to give it width and height.
 * - `useChartValues` builds what numbers and dates are written with (ADR 0164).
 * - `WidgetChart` is what a widget uses: it fills its cell and takes the format from its
 *   properties.
 * - `onPick` receives the click on a point (ADR 0205): the row the option declared in the data and
 *   the place of its series, with nothing of the library. It is what a widget emits as `row` (ADR
 *   0195).
 */
import {
  type ChartHandle,
  type ChartLanguage,
  type ChartOption,
  type ChartPick,
  type ChartPoint,
  type ChartSettings,
  type ChartValues,
  createChart,
} from "@mixto/charts";
import {
  FORMAT_REASONS,
  type FormatEnvironment,
  type FormatReason,
  tolerantFormatter,
} from "@mixto/core/format";
import type { WidgetFormat } from "@mixto/widgets";
import { type RefObject, useContext, useEffect, useMemo, useRef } from "react";
import { useChartTheme } from "./chart-theme";
import { ENTRANCE_EASING, EntranceContext } from "./entrance";

/**
 * The environment with which a chart writes its values: that of the workspace and the day its week starts.
 */
export type ChartEnvironment = FormatEnvironment & {
  /** 1 Monday ... 7 Sunday. */
  readonly weekStart: number;
};

/**
 * The languages in which the layer writes its own. Another screen language is drawn in the first.
 */
const LANGUAGES: readonly ChartLanguage[] = ["es", "en"];

export function chartLanguage(locale: string): ChartLanguage {
  const base = locale.toLowerCase().split("-")[0];
  return LANGUAGES.find((language) => language === base) ?? "es";
}

/**
 * What a chart writes its values with. It is the same object while the environment and the texts do
 * not change: a screen that is asked for again does not build the chart once more.
 */
export function useChartValues(
  environment: ChartEnvironment,
  reasonText: (reason: FormatReason) => string,
): ChartValues {
  const { locale, words, timeZone, currency, weekStart } = environment;
  const written = JSON.stringify({
    locale,
    words,
    timeZone,
    currency,
    weekStart,
    reasons: Object.fromEntries(FORMAT_REASONS.map((reason) => [reason, reasonText(reason)])),
  });
  return useMemo(() => {
    const {
      reasons,
      weekStart: start,
      ...own
    } = JSON.parse(written) as ChartEnvironment & { reasons: Record<string, string> };
    return {
      format: tolerantFormatter(own),
      reasonText: (reason) => reasons[reason] ?? reason,
      weekStart: start,
    };
  }, [written]);
}

/** Who receives the click on a point. */
export type ChartPickHandler = (pick: ChartPick) => void;

/** Who is told which column is pointed at (ADR 0339). */
export type ChartPointHandler = (point: ChartPoint | null) => void;

/** The last thing `ChartCanvas` received: the chart reads it without being built again. */
export interface CanvasLatest {
  theme: ChartSettings["theme"];
  option: ChartOption;
  onPick: ChartPickHandler | undefined;
  onPoint?: ChartPointHandler | undefined;
}

/**
 * What the chart of `ChartCanvas` is built with. With `listening`, the click always reaches the
 * last thing passed in `onPick`: a widget that changes `onPick` does not build the chart again.
 * Without `listening`, the layer does not listen to clicks; `ChartCanvas` builds the chart again
 * when a widget gains or loses its `onPick`, which happens only when its interactions change.
 */
export function canvasSettings(
  latest: RefObject<CanvasLatest>,
  fixed: Pick<ChartSettings, "values" | "language" | "motion">,
  listening: boolean,
): ChartSettings {
  const { theme, option } = latest.current;
  return {
    theme,
    option,
    ...fixed,
    ...(listening ? { onPick: (pick: ChartPick) => latest.current.onPick?.(pick) } : {}),
    ...(latest.current.onPoint
      ? { onPoint: (point: ChartPoint | null) => latest.current.onPoint?.(point) }
      : {}),
  };
}

export function ChartCanvas({
  option,
  values,
  locale,
  className,
  onPick,
  onPoint,
  pointing,
  onReady,
}: {
  option: ChartOption;
  values: ChartValues;
  /** The screen language: the layer writes its own texts in it. */
  locale: string;
  className: string;
  /** The click on a point with a declared row (ADR 0205). */
  onPick?: ChartPickHandler | undefined;
  /** Each time another column is pointed at. Whoever draws the chart always passes it, or never. */
  onPoint?: ChartPointHandler | undefined;
  /** Told of the chart once it is drawn, and of none when it goes: to ask it where a value is. */
  onReady?: ((chart: ChartHandle | null) => void) | undefined;
  /** Where to leave how to point at a column from outside. */
  pointing?: RefObject<((index: number | null) => void) | null> | undefined;
}) {
  const theme = useChartTheme();
  const language = chartLanguage(locale);
  const box = useRef<HTMLDivElement>(null);
  const handle = useRef<ChartHandle | null>(null);
  const latest = useRef<CanvasLatest>({ theme, option, onPick, onPoint });
  const ready = useRef(onReady);
  ready.current = onReady;
  latest.current = { theme, option, onPick, onPoint };
  const listening = onPick !== undefined;
  const entrance = useContext(EntranceContext);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const moving = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const sized = new ResizeObserver(() => handle.current?.resize());
    const draw = (motion: ChartSettings["motion"]) => {
      handle.current = createChart(
        element,
        canvasSettings(latest, { values, language, motion }, listening),
      );
      sized.observe(element);
      ready.current?.(handle.current);
    };
    // In a cell of the viewer it is drawn when it is seen, at the pace of the rest (ADR 0302).
    const forget = entrance?.whenSeen((duration) =>
      draw(moving && { duration, easing: ENTRANCE_EASING }),
    );
    if (!entrance) draw(moving);
    return () => {
      forget?.();
      sized.disconnect();
      handle.current?.dispose();
      handle.current = null;
      ready.current?.(null);
    };
  }, [language, values, listening, entrance]);

  useEffect(() => {
    if (!pointing) return;
    pointing.current = (index) => handle.current?.point(index);
    return () => {
      pointing.current = null;
    };
  }, [pointing]);
  useEffect(() => handle.current?.setTheme(theme), [theme]);
  useEffect(() => handle.current?.setOption(option), [option]);

  return <div ref={box} data-chart className={className} />;
}

/**
 * The chart of a widget. It carries no visible title: the cell's one is set by the viewer. `label`
 * is its name for whoever does not see it. It fills the cell and never asks it for height (design
 * rule 7 of ADR 0173): the drawing goes in a box with absolute position, and the figure has a
 * minimum height so that a cell without its own height does not leave it at nothing.
 */
export function WidgetChart({
  option,
  label,
  locale,
  format,
  onPick,
  onPoint,
  pointing,
  onReady,
  low = false,
  boxed = false,
}: {
  option: ChartOption;
  label: string;
  /** `props.locale` of the widget. */
  locale: string;
  /** `props.format` of the widget. */
  format: WidgetFormat;
  /**
   * The click on a point (ADR 0205): the row the option declared in the data (`row`) and the place
   * of its series, or `null` if a whole category was chosen. The widget emits it with
   * `pointSelection` (ADR 0195). Without interactions, it is not passed.
   */
  onPick?: ChartPickHandler | undefined;
  /** Those of a plot with its figures in columns (`plot-columns.tsx`). */
  onPoint?: ChartPointHandler | undefined;
  pointing?: RefObject<((index: number | null) => void) | null> | undefined;
  onReady?: ((chart: ChartHandle | null) => void) | undefined;
  /** A chart without a value axis says more or less, and needs less height (ADR 0311). */
  low?: boolean | undefined;
  /** Where it goes already says how tall it is: it asks for no height of its own (ADR 0361). */
  boxed?: boolean | undefined;
}) {
  const values = useChartValues(format.environment, format.reasonText);
  return (
    <figure
      aria-label={label}
      className={boxed ? WIDGET_CHART_BOXED : low ? WIDGET_CHART_LOW : WIDGET_CHART}
    >
      <ChartCanvas
        option={option}
        values={values}
        locale={locale}
        className="absolute inset-0"
        onPick={onPick}
        onPoint={onPoint}
        pointing={pointing}
        onReady={onReady}
      />
    </figure>
  );
}

/** The classes of the figure of `WidgetChart`. The minimum height goes in theme space units. */
export const WIDGET_CHART = "relative m-0 min-h-32 min-w-0 flex-1";
const WIDGET_CHART_LOW = "relative m-0 min-h-24 min-w-0 flex-1";
const WIDGET_CHART_BOXED = "relative m-0 min-h-0 min-w-0 flex-1";

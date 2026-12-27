"use client";

/**
 * Un gráfico en la pantalla, para la app y para los widgets (ADR 0194). Es la única pieza de React
 * sobre la capa de gráficos (`@mixto/charts`, ADR 0142): arma el gráfico, lo redibuja cuando cambia
 * el tema o el tamaño de su caja y lo suelta al salir.
 *
 * - `ChartCanvas` es la caja con el dibujo. Recibe datos y disposición en `option`, que se arma una
 *   vez por cambio de datos (`useMemo`); los colores y la letra los pone la capa con el tema
 *   activo. Su `className` tiene que darle ancho y alto.
 * - `useChartValues` arma con qué se escriben los números y las fechas (ADR 0164).
 * - `WidgetChart` es lo que usa un widget: llena su celda y toma el formato de sus propiedades.
 * - `onPick` recibe el clic en un punto (ADR 0205): la fila que la opción declaró en el dato y el
 *   lugar de su serie, sin nada de la librería. Es lo que un widget emite como `row` (ADR 0195).
 */
import {
  type ChartHandle,
  type ChartLanguage,
  type ChartOption,
  type ChartPick,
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
import { type RefObject, useEffect, useMemo, useRef } from "react";
import { useChartTheme } from "./chart-theme";

/** El entorno con que un gráfico escribe sus valores: el del espacio y el día en que empieza su semana. */
export type ChartEnvironment = FormatEnvironment & {
  /** 1 lunes ... 7 domingo. */
  readonly weekStart: number;
};

/** Los idiomas en que la capa escribe lo suyo. Otro idioma de pantalla se dibuja en el primero. */
const LANGUAGES: readonly ChartLanguage[] = ["es", "en"];

export function chartLanguage(locale: string): ChartLanguage {
  const base = locale.toLowerCase().split("-")[0];
  return LANGUAGES.find((language) => language === base) ?? "es";
}

/**
 * Con qué escribe un gráfico sus valores. Es el mismo objeto mientras el entorno y los textos no
 * cambien: una pantalla que se pide de nuevo no arma el gráfico otra vez.
 */
export function useChartValues(
  environment: ChartEnvironment,
  reasonText: (reason: FormatReason) => string,
): ChartValues {
  const { locale, timeZone, currency, weekStart } = environment;
  const written = JSON.stringify({
    locale,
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

/** Quien recibe el clic en un punto. */
export type ChartPickHandler = (pick: ChartPick) => void;

/** Lo último que recibió `ChartCanvas`: el gráfico lo lee sin armarse de nuevo. */
export interface CanvasLatest {
  theme: ChartSettings["theme"];
  option: ChartOption;
  onPick: ChartPickHandler | undefined;
}

/**
 * Con qué se arma el gráfico de `ChartCanvas`. Con `listening`, el clic llega siempre a lo último
 * que se le pasó en `onPick`: un widget que cambia de `onPick` no arma el gráfico otra vez. Sin
 * `listening`, la capa no escucha clics; `ChartCanvas` arma el gráfico de nuevo cuando un widget
 * gana o pierde su `onPick`, que pasa solo cuando cambian sus interacciones.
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
  };
}

export function ChartCanvas({
  option,
  values,
  locale,
  className,
  onPick,
}: {
  option: ChartOption;
  values: ChartValues;
  /** El idioma de la pantalla: en él escribe la capa sus propios textos. */
  locale: string;
  className: string;
  /** El clic en un punto con fila declarada (ADR 0205). */
  onPick?: ChartPickHandler | undefined;
}) {
  const theme = useChartTheme();
  const language = chartLanguage(locale);
  const box = useRef<HTMLDivElement>(null);
  const handle = useRef<ChartHandle | null>(null);
  const latest = useRef<CanvasLatest>({ theme, option, onPick });
  latest.current = { theme, option, onPick };
  const listening = onPick !== undefined;

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const motion = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const chart = createChart(
      element,
      canvasSettings(latest, { values, language, motion }, listening),
    );
    handle.current = chart;
    const sized = new ResizeObserver(() => chart.resize());
    sized.observe(element);
    return () => {
      sized.disconnect();
      handle.current = null;
      chart.dispose();
    };
  }, [language, values, listening]);

  useEffect(() => handle.current?.setTheme(theme), [theme]);
  useEffect(() => handle.current?.setOption(option), [option]);

  return <div ref={box} data-chart className={className} />;
}

/**
 * El gráfico de un widget. No lleva título a la vista: el de la celda lo pone el visor. `label` es
 * su nombre para quien no lo ve. Llena la celda y nunca le pide alto (regla de diseño 7 del ADR
 * 0173): el dibujo va en una caja con posición absoluta, y la figura tiene un alto mínimo para que
 * una celda sin alto propio no lo deje en nada.
 */
export function WidgetChart({
  option,
  label,
  locale,
  format,
  onPick,
}: {
  option: ChartOption;
  label: string;
  /** `props.locale` del widget. */
  locale: string;
  /** `props.format` del widget. */
  format: WidgetFormat;
  /**
   * El clic en un punto (ADR 0205): la fila que la opción declaró en el dato (`row`) y el lugar de
   * su serie, o `null` si se eligió una categoría entera. El widget lo emite con
   * `pointSelection` (ADR 0195). Sin interacciones, no se pasa.
   */
  onPick?: ChartPickHandler | undefined;
}) {
  const values = useChartValues(format.environment, format.reasonText);
  return (
    <figure aria-label={label} className={WIDGET_CHART}>
      <ChartCanvas
        option={option}
        values={values}
        locale={locale}
        className="absolute inset-0"
        onPick={onPick}
      />
    </figure>
  );
}

/** Las clases de la figura de `WidgetChart`. El alto mínimo va en unidades de espacio del tema. */
export const WIDGET_CHART = "relative m-0 min-h-32 min-w-0 flex-1";

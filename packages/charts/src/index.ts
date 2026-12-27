/**
 * La capa de gráficos: la única puerta del producto a la librería (ADR 0142). Nadie más la
 * importa (`pnpm lint` lo comprueba) y esta puerta no entrega la instancia ni sus tipos.
 */
export { type ChartHandle, type ChartLanguage, type ChartSettings, createChart } from "./chart";
export {
  CHART_SERIES_TYPES,
  type ChartOption,
  ChartOptionError,
  type ChartSeriesType,
  checkChartOption,
  type MarkValueIs,
} from "./option";
export type { ChartPick } from "./pick";
export type { ChartValues } from "./value-format";

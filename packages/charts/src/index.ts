/**
 * The chart layer: the product's only door to the library (ADR 0142). Nobody else imports it
 * (`pnpm lint` checks it) and this door delivers neither the instance nor its types.
 */

export type { BarPieces, PieceKind } from "./bar-pieces";
export { createChart } from "./create";
export type { ChartHandle, ChartLanguage, ChartSettings } from "./open";
export {
  CHART_SERIES_TYPES,
  type ChartOption,
  ChartOptionError,
  type ChartSeriesType,
  checkChartOption,
  type DrawMotion,
  type MarkValueIs,
  type RestDrawn,
} from "./option";
export type { ChartPick } from "./pick";
export type { ChartPoint } from "./point";
export type { ChartValues } from "./value-format";

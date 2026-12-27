/// <reference path="./lang.d.ts" />
/**
 * Lo que la capa usa de la librería, registrado por módulos: la app solo carga esto. Un módulo
 * nuevo trae colores por defecto propios, así que entra con su caso en `drawn.test.ts`.
 */
import {
  BarChart,
  BoxplotChart,
  FunnelChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
  TreeChart,
  TreemapChart,
} from "echarts/charts";
import {
  AriaComponent,
  DataZoomInsideComponent,
  GridComponent,
  LegendPlainComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  RadarComponent,
  TooltipComponent,
  VisualMapContinuousComponent,
} from "echarts/components";
import { env, format, init, PRIORITY, registerLocale, registerVisual, use } from "echarts/core";
import langES from "echarts/i18n/langES-obj.js";
import { CanvasRenderer } from "echarts/renderers";
import { type BarShapeModels, roundBarEnds } from "./bar-shape";
import { type LineAreaModels, type LineEndModels, showLineEnds, softenLineAreas } from "./line-end";
import { keepLineColors, type LineModels } from "./line-highlight";
import {
  type ColorModels,
  colorSeriesByPlace,
  keepRadarColors,
  type PaletteModels,
  paintSankeyNodes,
} from "./series-colors";
import {
  restoreSpokenValues,
  type SpokenModels,
  writeSpokenValues,
  writeTooltipNames,
} from "./spoken-values";
import "./time-scale";
import "./tooltip-font";

use([
  BarChart,
  BoxplotChart,
  FunnelChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
  TreeChart,
  TreemapChart,
  AriaComponent,
  DataZoomInsideComponent,
  GridComponent,
  LegendPlainComponent,
  // Las marcas sobre una serie: líneas de referencia, bandas y anotaciones (ADR 0194).
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  RadarComponent,
  TooltipComponent,
  VisualMapContinuousComponent,
  // Solo lienzo: el dibujo vectorial de la librería escribe la letra como atributo `style`.
  CanvasRenderer,
]);
registerLocale("ES", langES);
// Justo antes de que la librería reparta los colores de las series.
registerVisual(PRIORITY.VISUAL.GLOBAL - 1, (models: unknown) =>
  colorSeriesByPlace(models as PaletteModels),
);
// Después de que la librería reparte los colores y antes de que arme las piezas.
registerVisual(PRIORITY.VISUAL.COMPONENT, (models: unknown) =>
  keepLineColors(models as LineModels),
);

registerVisual(PRIORITY.VISUAL.COMPONENT, (models: unknown) =>
  paintSankeyNodes(models as ColorModels),
);
// El radar reparte un color por figura, y eso pasa más tarde que el reparto por serie.
registerVisual(PRIORITY.VISUAL.CHART_ITEM + 1, (models: unknown) =>
  keepRadarColors(models as ColorModels),
);

// La punta de cada barra, según hacia dónde crece.
registerVisual(PRIORITY.VISUAL.COMPONENT, (models: unknown) =>
  roundBarEnds(models as BarShapeModels),
);
// El relleno bajo una línea, en la serie que lo pidió.
registerVisual(PRIORITY.VISUAL.COMPONENT, (models: unknown) =>
  softenLineAreas(models as LineAreaModels),
);
// De los puntos de una línea solo se ve el último: va después del reparto de color por punto.
registerVisual(PRIORITY.VISUAL.CHART_ITEM + 1, (models: unknown) =>
  showLineEnds(models as LineEndModels),
);

registerVisual(PRIORITY.VISUAL.COMPONENT + 1, (models: unknown) =>
  writeTooltipNames(models as SpokenModels),
);
// Antes y después del resumen para lector de pantalla, que escribe los valores como llegan.
registerVisual(PRIORITY.VISUAL.ARIA - 1, (models: unknown) =>
  writeSpokenValues(models as SpokenModels),
);
registerVisual(PRIORITY.VISUAL.ARIA + 1, (models: unknown) =>
  restoreSpokenValues(models as SpokenModels),
);

/** Cuánto mide de ancho un texto con esa letra (`"12px Geist"`), medido como lo mide el dibujo. */
const textWidth = (text: string, font: string): number => format.getTextRect(text, font).width;

export { env, init, textWidth, use };

/**
 * Dos repartos de color que la librería hace por su cuenta y un tema no puede corregir (ADR 0194).
 * Las dos etapas corren después de que la librería reparte los colores y antes de que arme las
 * piezas, como la de las líneas (`line-highlight.ts`).
 *
 * - **Sankey.** La librería pinta cada nodo con una mezcla de los colores de la paleta según su
 *   valor: un color que no está en el tema. Aquí cada nodo toma un color de la paleta por su
 *   orden, y la paleta vuelve a empezar cuando se acaba.
 * - **Series.** La librería reparte un color por nombre de serie: dos series que se llaman igual
 *   salían del mismo color, y la leyenda de la capa, que pinta por lugar, decía otra cosa.
 *   Aquí cada serie pide su color por su lugar, antes del reparto (`colorSeriesByPlace`).
 * - **Radar.** Al resaltar una figura la librería aclara su trazo, y la serie no puede decir de
 *   qué color queda porque cada figura tiene el suyo. Aquí cada figura recibe, para el resaltado,
 *   el color que la librería le asignó. Eso vale también para los símbolos, si la opción los
 *   pide: sin esta etapa su relleno también se aclara.
 */

import { CONTINUES, FOLLOWS } from "./declared";

interface Visuals {
  setVisual(key: string, value: unknown): void;
}

interface Style {
  fill?: unknown;
  stroke?: unknown;
}

export interface ColorModels {
  eachSeriesByType(
    type: "sankey",
    each: (series: { get(key: "color"): unknown; getGraph(): { nodes: Visuals[] } }) => void,
  ): void;
  eachSeriesByType(
    type: "radar",
    each: (series: {
      getData(): {
        count(): number;
        getItemVisual(index: number, key: "style"): Style;
        getRawDataItem(index: number): unknown;
      };
    }) => void,
  ): void;
}

export function paintSankeyNodes(models: ColorModels): void {
  models.eachSeriesByType("sankey", (series) => {
    const palette = series.get("color");
    if (!Array.isArray(palette) || palette.length === 0) return;
    for (const [index, node] of series.getGraph().nodes.entries()) {
      const color: unknown = palette[index % palette.length];
      node.setVisual("color", color);
      node.setVisual("style", { fill: color });
    }
  });
}

/** `bindValues` entrega cada figura del radar como un objeto propio: aquí se puede escribir. */
export function keepRadarColors(models: ColorModels): void {
  models.eachSeriesByType("radar", (series) => {
    const data = series.getData();
    for (let index = 0; index < data.count(); index += 1) {
      const item = data.getRawDataItem(index);
      if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
      const style = data.getItemVisual(index, "style");
      const color = style.stroke ?? style.fill;
      const own = item as { emphasis?: { lineStyle?: object; areaStyle?: object } };
      own.emphasis = {
        ...own.emphasis,
        lineStyle: { ...own.emphasis?.lineStyle, color },
        areaStyle: { ...own.emphasis?.areaStyle, color },
      };
    }
  });
}

/** Lo que se usa de cada serie para el reparto por lugar. */
interface PaletteSeries {
  seriesIndex: number;
  name: string;
  get(key: typeof CONTINUES | typeof FOLLOWS): unknown;
  getColorFromPalette(name: string, scope: unknown, count?: number): unknown;
}

export interface PaletteModels {
  /** Todas las series, también las que la leyenda apaga (`eachSeries` las salta). */
  eachRawSeries(each: (series: PaletteSeries) => void): void;
}

/** Con qué clave pide cada serie su color en este dibujo. */
const placeOf = new WeakMap<PaletteSeries, string>();

/**
 * Cada serie pide su color de la paleta por su lugar, no por su nombre. Una proyección pide el de
 * la serie que continúa: la de antes con su mismo nombre (`CONTINUES`, `declared.ts`); una de
 * comparación, el de la serie que va justo antes (`FOLLOWS`). Corre antes
 * del reparto de la librería, que pide el color de cada serie sin un ámbito (`scope`); el de cada
 * dato lleva el de su serie y sigue por nombre. Una serie que ya trae su color no pide (una base,
 * `spacer`), y por eso no gasta un lugar de la paleta. La serie es la misma entre un redibujo y
 * otro: se envuelve una sola vez, y la clave se calcula en cada dibujo.
 *
 * Recorre todas las series, también las apagadas: la librería pide el color de todas
 * (`seriesStyleTask` corre sobre las series sin filtrar). Una serie sin envolver pediría por su
 * nombre, y ese nombre se mezclaría con las claves de lugar (una serie apagada que se llama
 * `serie 0` tomaría el color de la serie 0) o con el de otra serie del mismo nombre. Con todas
 * envueltas, en el reparto de series nadie pide por nombre: la librería solo pide sin ámbito ahí.
 */
export function colorSeriesByPlace(models: PaletteModels): void {
  const earlier: Array<{ name: string; place: string }> = [];
  models.eachRawSeries((series) => {
    const own = `serie ${series.seriesIndex}`;
    const continued =
      series.get(CONTINUES) === true
        ? earlier.findLast((one) => one.name === series.name)?.place
        : series.get(FOLLOWS) === true
          ? earlier.at(-1)?.place
          : undefined;
    if (continued === undefined) earlier.push({ name: series.name, place: own });
    const wrapped = placeOf.has(series);
    placeOf.set(series, continued ?? own);
    if (wrapped) return;
    const original = series.getColorFromPalette;
    series.getColorFromPalette = function (name, scope, count) {
      const place = placeOf.get(this);
      const key = (scope === null || scope === undefined) && place !== undefined ? place : name;
      return original.call(this, key, scope, count);
    };
  });
}

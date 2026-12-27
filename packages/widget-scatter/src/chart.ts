/**
 * La opción del gráfico de la dispersión, armada con lo que leyó el modelo. Solo dice datos y
 * disposición: los colores, la letra y cómo se escribe cada valor los pone la capa (ADR 0194).
 * Las líneas que parten los ejes son dos `markLine`, y cada cuadrante con nombre, un `markArea`
 * sin relleno (`filled: false`) que va de la esquina de las líneas al borde del dibujo: la
 * librería lleva al borde la esquina que no dice dónde está.
 */
import type { ChartOption, MarkValueIs } from "@mixto/charts";
import type { ValueFormat } from "@mixto/core/format";
import type { ScatterModel } from "./model";
import type { Quadrant } from "./options";

/** Lo ya escrito: el nombre de cada grupo, el de cada punto y el de cada cuadrante. */
export interface ScatterNames {
  readonly groups: readonly string[];
  /** Por grupo y por punto; `null`: el punto no tiene nombre. */
  readonly points: readonly (readonly (string | null)[])[];
  readonly quadrants: Readonly<Record<Quadrant, string | null>>;
}

export interface ScatterShapes {
  readonly x: ValueFormat | null;
  readonly y: ValueFormat | null;
}

/**
 * Un cuadrante como lo pide la librería: dos esquinas, la primera abajo a la izquierda. Lo que una
 * esquina no dice va al borde del dibujo (la primera, al de abajo o al de la izquierda; la
 * segunda, al de arriba o al de la derecha). El nombre va en la primera, en la esquina de fuera.
 */
export function quadrantArea(quadrant: Quadrant, x: number, y: number, name: string) {
  const right = quadrant === "topRight" || quadrant === "bottomRight";
  const top = quadrant === "topRight" || quadrant === "topLeft";
  const label = { position: `inside${top ? "Top" : "Bottom"}${right ? "Right" : "Left"}` };
  return [
    { name, label, ...(right ? { xAxis: x } : {}), ...(top ? { yAxis: y } : {}) },
    { ...(right ? {} : { xAxis: x }), ...(top ? {} : { yAxis: y }) },
  ];
}

/** Cuántos tramos busca la librería en un eje de valores (su `splitNumber` de fábrica). */
const TICKS = 5;

/**
 * El paso redondo de un eje para un tramo aproximado, con la regla de la librería: 1, 2, 3, 5 o
 * 10 por una potencia de diez. Así el eje que se arma aquí tiene las marcas que tendría solo.
 */
export function niceStep(rough: number): number {
  const power = 10 ** Math.floor(Math.log10(rough));
  const leading = rough / power;
  const nice = leading < 1.5 ? 1 : leading < 2.5 ? 2 : leading < 4 ? 3 : leading < 7 ? 5 : 10;
  return nice * power;
}

/**
 * De dónde a dónde va un eje, y cada cuánto lleva una marca. El eje cubre los puntos y la línea
 * que lo parte, aunque la línea esté puesta a mano fuera de ellos: si no, quedaba fuera del
 * dibujo y la cuenta por cuadrante hablaba de una línea que no se veía (revisión del contrato,
 * menor 11). Y deja aire: entre el dato más bajo o más alto y el borde hay al menos medio paso,
 * para que ningún punto quede sobre las cifras del eje ni cortado por el borde. El paso es el de
 * la librería para esos datos, y el borde cae en una marca.
 */
export function axisScale(
  values: readonly number[],
  line: number | null,
): { readonly min?: number; readonly max?: number; readonly interval?: number } {
  if (values.length === 0) return {};
  const reached = line === null ? values : [...values, line];
  const low = Math.min(...reached);
  const high = Math.max(...reached);
  const span = high - low;
  const step = niceStep(span > 0 ? span / TICKS : Math.abs(low) || 1);
  // Sin la cola del punto flotante (5,6000000000000005), que la escala escribiría: se redondea a
  // los decimales del paso. No es escribir un valor: la cifra sigue siendo un número.
  const places = Math.max(0, -Math.floor(Math.log10(step)));
  // Y sin menos cero (datos apenas bajo cero dan `-0` de máximo): `|| 0` lo deja en cero.
  const tidy = (value: number) => Math.round(value * 10 ** places) / 10 ** places || 0;
  return {
    min: tidy(Math.floor((low - step / 2) / step) * step),
    max: tidy(Math.ceil((high + step / 2) / step) * step),
    interval: step,
  };
}

export function scatterOption(
  model: ScatterModel,
  names: ScatterNames,
  shapes: ScatterShapes,
): ChartOption {
  // Cada línea dice si la puso la persona o salió de una cuenta: la capa la escribe por eso.
  const valueIs = (entered: boolean): MarkValueIs => (entered ? "entered" : "computed");
  const lines = [
    ...(model.xLine === null
      ? []
      : [{ xAxis: model.xLine, valueIs: valueIs(model.enteredLines.x) }]),
    ...(model.yLine === null
      ? []
      : [{ yAxis: model.yLine, valueIs: valueIs(model.enteredLines.y) }]),
  ];
  const { xLine, yLine } = model;
  const points = model.groups.flatMap((group) => group.points);
  const areas =
    xLine === null || yLine === null
      ? []
      : (Object.entries(names.quadrants) as [Quadrant, string | null][]).flatMap(
          ([quadrant, name]) => (name === null ? [] : [quadrantArea(quadrant, xLine, yLine, name)]),
        );
  const marks = {
    ...(lines.length > 0 ? { markLine: { symbol: "none", data: lines } } : {}),
    ...(areas.length > 0 ? { markArea: { filled: false, data: areas } } : {}),
  };
  return {
    tooltip: { trigger: "item" },
    xAxis: {
      type: "value",
      scale: true,
      ...axisScale(
        points.map((point) => point.x),
        model.xLine,
      ),
      ...(shapes.x ? { valueFormat: shapes.x } : {}),
    },
    yAxis: {
      type: "value",
      scale: true,
      ...axisScale(
        points.map((point) => point.y),
        model.yLine,
      ),
      ...(shapes.y ? { valueFormat: shapes.y } : {}),
    },
    series: model.groups.map((group, index) => ({
      type: "scatter",
      name: names.groups[index] ?? "",
      // Las líneas y los cuadrantes son de todo el dibujo: van una vez, en la primera serie.
      ...(index === 0 ? marks : {}),
      data: group.points.map((point, at) => {
        const name = names.points[index]?.[at] ?? null;
        // Cada punto es una fila y la declara (ADR 0205), también los del grupo «Otros».
        const value = [point.x, point.y];
        return name === null ? { value, row: point.row } : { name, value, row: point.row };
      }),
    })),
  };
}

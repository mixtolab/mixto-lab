/** A drawing as a bag of pieces, to compare two charts that have to look the same. */
import { chartTheme, factoryTheme } from "@mixto/core";
import { openChart } from "../chart";
import type { ChartOption } from "../option";
import { picture, SVG_SURFACE, svgOf } from "./draw";
import { placesOf } from "./hostile-text";
import { MARKED } from "./marked-values";

export const SETTINGS = {
  theme: chartTheme(factoryTheme, "light"),
  values: MARKED,
  language: "es",
  motion: false,
} as const;

/**
 * Where each shape and text ends up and with what style, in no particular order: a redraw adds
 * them in another one than a first drawing.
 */
export function piecesOf(svg: string): string[] {
  return (
    placesOf(picture(svg)).match(/<(?:path|circle|ellipse|rect|polyline|line|text)\b[^>]*>/g) ?? []
  ).sort();
}

/** The pieces of a chart drawn from scratch. */
export function firstDrawing(option: ChartOption): string[] {
  const { chart } = openChart(null, { ...SETTINGS, option }, SVG_SURFACE);
  const pieces = piecesOf(svgOf(chart));
  chart.dispose();
  return pieces;
}

"use client";

/**
 * Cómo escriben los gráficos de la app sus números y fechas (ADR 0164): la función única, con el
 * idioma, la zona horaria y la moneda **del espacio**, que llegan con la pantalla. Lo que no se
 * puede escribir se dice con las claves `format.reasons`, en el idioma de la pantalla. Las marcas
 * de un eje de tiempo caen en esa misma zona, con las semanas desde el día que dice el espacio
 * (ADR 0169). Lo arma la pieza común, igual que para un widget (ADR 0194).
 */
import type { ChartValues } from "@mixto/charts";
import { useChartValues as useValues } from "@mixto/widgets-kit/chart";
import { useTranslations } from "next-intl";
import { useChartFormatEnvironment } from "./chart-format-provider";

/**
 * Es el mismo objeto mientras el formato y los textos no cambien: una pantalla que se pide de
 * nuevo no arma el gráfico otra vez.
 */
export function useChartValues(): ChartValues {
  return useValues(useChartFormatEnvironment(), useTranslations("format.reasons"));
}

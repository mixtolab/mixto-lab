"use client";

import type { ChartOption } from "@mixto/charts";
import { ChartCanvas } from "@mixto/widgets-kit/chart";
import { useLocale } from "next-intl";
import { useChartValues } from "./chart-format";

/**
 * Un gráfico en una pantalla de la app, con su nombre a la vista. El dibujo es el de la pieza
 * común (`ChartCanvas`, ADR 0194), el mismo que usan los widgets: recibe datos y disposición en
 * `option`, que se arma una vez por cambio de datos (`useMemo`); los colores, la letra y su tamaño
 * los pone la capa con el tema activo, y los números y las fechas se escriben con el formato del
 * espacio. La caja la define `className`, que tiene que darle alto.
 */
export function Chart({
  option,
  label,
  className,
}: {
  option: ChartOption;
  /** El nombre del gráfico para quien no lo ve. */
  label: string;
  className: string;
}) {
  const locale = useLocale();
  const values = useChartValues();
  return (
    <figure aria-label={label} className="flex min-w-0 flex-col gap-2">
      <figcaption className="text-body font-emphasis">{label}</figcaption>
      <ChartCanvas option={option} values={values} locale={locale} className={className} />
    </figure>
  );
}

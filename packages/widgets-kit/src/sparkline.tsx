/**
 * El minigráfico a la vista: la línea, el punto del último valor y, para quien no la ve, el resumen
 * y la tabla de sus puntos. Los textos llegan ya escritos y en el idioma de la persona.
 */
import type { ReactNode } from "react";
import { SPARK_HEIGHT, SPARK_WIDTH, sparkDot, sparkPath, sparkTail, type Trend } from "./spark";

export interface SparklineProps {
  readonly trend: Trend;
  /** Los nombres de las columnas del resultado de la tendencia, para la tabla. */
  readonly columns: readonly { readonly name: string }[];
  readonly summary: string;
  readonly caption: string;
  readonly writeAxis: (value: unknown) => ReactNode;
  readonly writeValue: (value: unknown) => ReactNode;
  /** The color class of the last step and its point; the rest of the line is muted. */
  readonly accent: string;
  /** El tamaño de la caja: el dibujo la llena. */
  readonly className: string;
}

export function Sparkline({
  trend,
  columns,
  summary,
  caption,
  writeAxis,
  writeValue,
  accent,
  className,
}: SparklineProps) {
  const levels = trend.points.map((point) => point.value);
  return (
    <figure className={`relative m-0 ${className}`}>
      {/* El dibujo llena la caja sin darle alto: si no, el SVG pediría ser cuadrado. */}
      <div className="absolute inset-0.5">
        <svg
          role="img"
          aria-label={summary}
          viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`}
          preserveAspectRatio="none"
          className="block size-full overflow-visible fill-none"
        >
          <path
            d={sparkPath(levels)}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            className="stroke-(length:--mx-stroke-spark) stroke-chart-muted"
          />
          {levels.length < 2 ? null : (
            <path
              d={sparkTail(levels)}
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              className={`stroke-(length:--mx-stroke-spark) ${accent}`}
            />
          )}
          <path
            d={sparkDot(levels)}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className={`stroke-(length:--spacing) ${accent}`}
          />
        </svg>
      </div>
      {/* La tabla va dentro de una caja oculta: una tabla no obedece el ancho de `sr-only`, se
          queda del ancho de su contenido y hacía desplazar la página de lado en teléfono. */}
      <div className="sr-only">
        <table>
          <caption>{caption}</caption>
          <thead>
            <tr>
              <th scope="col">{columns[trend.axisColumn]?.name}</th>
              <th scope="col">{columns[trend.valueColumn]?.name}</th>
            </tr>
          </thead>
          <tbody>
            {trend.points.map((point) => (
              <tr key={point.id}>
                <th scope="row">{writeAxis(point.axis)}</th>
                <td>{writeValue(point.raw)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

/**
 * The sparkline in sight: the line, the point of the last value and, for whoever does not see it,
 * the summary and the table of its points. The texts arrive already written and in the person's
 * language.
 */
import type { ReactNode } from "react";
import { SPARK_HEIGHT, SPARK_WIDTH, sparkDot, sparkPath, sparkTail, type Trend } from "./spark";

export interface SparklineProps {
  readonly trend: Trend;
  /** The names of the columns of the trend result, for the table. */
  readonly columns: readonly { readonly name: string }[];
  readonly summary: string;
  readonly caption: string;
  readonly writeAxis: (value: unknown) => ReactNode;
  readonly writeValue: (value: unknown) => ReactNode;
  /** The color class of the last step and its point; the rest of the line is muted. */
  readonly accent: string;
  /** The line curves between its points. */
  readonly smooth: boolean;
  /** The size of the box: the drawing fills it. */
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
  smooth,
  className,
}: SparklineProps) {
  const levels = trend.points.map((point) => point.value);
  return (
    <figure className={`relative m-0 ${className}`}>
      {/* The drawing fills the box without giving it height, or the SVG would ask to be square. */}
      <div data-enter="line" className="absolute inset-0.5">
        <svg
          role="img"
          aria-label={summary}
          viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`}
          preserveAspectRatio="none"
          className="block size-full overflow-visible fill-none"
        >
          <path
            d={sparkPath(levels, smooth)}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            className="stroke-(length:--mx-stroke-spark) stroke-chart-muted"
          />
          {levels.length < 2 ? null : (
            <path
              d={sparkTail(levels, smooth)}
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              className={`stroke-(length:--mx-stroke-spark) ${accent}`}
            />
          )}
          <path
            data-enter="tip"
            d={sparkDot(levels)}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className={`stroke-(length:--spacing) ${accent}`}
          />
        </svg>
      </div>
      {/* The table goes inside a hidden box: a table does not obey the width of `sr-only`, it stays
          at the width of its content and made the page scroll sideways on a phone. */}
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

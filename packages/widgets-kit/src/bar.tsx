/**
 * La barra de un valor contra el mayor de su grupo (ADR 0191): la usan la celda con barra de la
 * tabla y cada renglón de la lista de ranking. Su largo sale del dato como viene, sin `style`: es
 * un dibujo que se estira, con la parte llena pintada del color de la paleta del tema.
 */
import type { Accent } from "./choices";
import { toNumber } from "./numbers";

/** El relleno de cada color de la paleta. */
export const ACCENT_FILL: Readonly<Record<Accent, string>> = {
  chart1: "fill-chart-1",
  chart2: "fill-chart-2",
  chart3: "fill-chart-3",
  chart4: "fill-chart-4",
  chart5: "fill-chart-5",
  chart6: "fill-chart-6",
};

/** El mayor tamaño (sin signo) entre los valores que son números; 0 si no hay ninguno. */
export function maxAbsOf(values: Iterable<unknown>): number {
  let max = 0;
  for (const value of values) {
    const size = Math.abs(toNumber(value) ?? 0);
    if (size > max) max = size;
  }
  return max;
}

/** Cuánto de la barra ocupa un valor, de 0 a 100, contra el mayor de su grupo. */
export function barShare(value: unknown, maxAbs: number): number {
  const number = toNumber(value);
  if (number === null || !(maxAbs > 0)) return 0;
  return Math.min(100, Math.round((Math.abs(number) / maxAbs) * 1000) / 10);
}

/** La barra. `className` le da su tamaño con medidas del tema; es un adorno: el valor va escrito al lado. */
export function Bar({
  share,
  accent,
  className,
  fill,
}: {
  /** De 0 a 100 (`barShare`). */
  share: number;
  accent: Accent;
  className: string;
  /** El relleno cuando no es el del acento: un color de estado del tema. */
  fill?: string | undefined;
}) {
  return (
    <svg
      aria-hidden="true"
      data-share={share}
      viewBox="0 0 100 1"
      preserveAspectRatio="none"
      className={`shrink-0 rounded-theme bg-muted ${className}`}
    >
      <path d={`M0 0h${share}v1H0z`} className={fill ?? ACCENT_FILL[accent]} />
    </svg>
  );
}

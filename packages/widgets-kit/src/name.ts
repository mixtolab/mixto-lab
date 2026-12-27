import type { WidgetColumn } from "@mixto/widgets";

/**
 * El nombre de una parte de un widget (un indicador de la fila, una serie, una columna): en
 * `body` apagado, como la maqueta Tinta (ADR 0173, regla de diseño 4). Se lee siempre entero: si
 * no cabe en su renglón se parte en otro, también dentro de una palabra larga (un nombre de columna
 * sin espacios). Nunca se corta con puntos suspensivos, que dejan el resto sin forma de leerse
 * (ADR 0184).
 */
export const PART_NAME = "min-w-0 break-words text-body text-muted-foreground";

/**
 * Cómo se llama una columna para quien mira: el rótulo que la persona le dio en el dataset, que
 * llega con la columna como el formato. Sin rótulo, lo que se pase en `fallback` (una clave de
 * idioma neutra, o `null` donde no se dibuja nada). Nunca `name`, que es el nombre técnico de la
 * fuente (ADR 0193, «El nombre de una columna»).
 */
export function columnLabel<Fallback extends string | null>(
  column: WidgetColumn | null | undefined,
  fallback: Fallback,
): string | Fallback {
  const label = column?.label;
  return label === undefined || label === "" ? fallback : label;
}

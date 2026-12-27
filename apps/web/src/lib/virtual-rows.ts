/**
 * Qué filas de una tabla larga se pintan. La tabla de resultados solo dibuja las que se ven (más
 * unas pocas de margen), para que mil filas no pesen más que veinte.
 */
export interface RowWindow {
  /** Primera fila que se pinta. */
  start: number;
  /** Una después de la última que se pinta. */
  end: number;
  /** Alto que ocupan las filas de arriba que no se pintan. */
  offsetTop: number;
  /** Alto de la tabla completa. */
  totalHeight: number;
}

export function rowWindow(input: {
  scrollTop: number;
  viewportHeight: number;
  rowHeight: number;
  total: number;
  overscan?: number;
}): RowWindow {
  const overscan = input.overscan ?? 8;
  const rowHeight = Math.max(1, input.rowHeight);
  const total = Math.max(0, input.total);
  const first = Math.floor(Math.max(0, input.scrollTop) / rowHeight);
  const visible = Math.ceil(Math.max(0, input.viewportHeight) / rowHeight);
  const start = Math.min(total, Math.max(0, first - overscan));
  const end = Math.min(total, first + visible + overscan);
  return {
    start,
    end: Math.max(start, end),
    offsetTop: start * rowHeight,
    totalHeight: total * rowHeight,
  };
}

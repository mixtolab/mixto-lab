/**
 * Los nombres de un eje de categorías (ADR 0241). De fábrica la librería esconde los que no caben y
 * quedan barras sin nombre. Si enteros no se pisan con el de al lado, se escriben todos. Si se
 * pisan y hay sitio, el que es largo se corta con «…» (el aviso al pasar el cursor lo dice entero).
 * Sin sitio decide la librería, y también con fechas: una fecha cortada no dice nada.
 */
/** Sobre esta cantidad no se intenta: los nombres no se leerían. */
const MAX_NAMED = 30;
/** Con menos ancho que este por categoría, un nombre cortado no dice nada. */
const MIN_BAND = 44;
const GAP = 4;
/** Cómo llega una fecha al eje (ISO 8601). */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Un alias y no una interfaz: la librería recibe cualquier objeto con llaves de texto.
export type CategoryLabels = {
  readonly xAxis: {
    readonly axisLabel: {
      readonly interval: 0 | "auto";
      readonly overflow: "truncate" | "none";
      readonly width: number | null;
    };
  };
};

export interface LabelMeasures {
  /** En qué píxel quedó la categoría número `index`. */
  readonly positionOf: (index: number) => unknown;
  /** Cuánto mide un nombre escrito con la letra del eje. */
  readonly widthOf: (text: string) => number;
}

/**
 * Lo que se agrega a la opción de un gráfico ya dibujado, o `null` si no tiene un eje de categorías
 * abajo. El tramo de cada nombre se mide en el dibujo, así que ya descuenta lo que ocupan los ejes
 * de los lados, sean cifras o nombres largos (un mapa de calor). Vale en los dos sentidos: al
 * angostarse el lienzo devuelve lo de fábrica.
 */
export function categoryLabels(
  option: Readonly<Record<string, unknown>>,
  { positionOf, widthOf }: LabelMeasures,
): CategoryLabels | null {
  const axis: unknown = option.xAxis;
  if (!isRecord(axis) || axis.type !== "category" || !Array.isArray(axis.data)) return null;
  const count = axis.data.length;
  if (count < 2 || count > MAX_NAMED) return null;
  const first = positionOf(0);
  const second = positionOf(1);
  if (typeof first !== "number" || typeof second !== "number") return null;
  const band = Math.floor(Math.abs(second - first));
  // Sin medidas (un lienzo sin ancho) no hay nada que ajustar.
  if (!Number.isFinite(band) || band <= 0) return null;

  const values = axis.data.map((item: unknown) => (isRecord(item) ? item.value : item));
  const format = isRecord(axis.axisLabel) ? axis.axisLabel.formatter : undefined;
  const widths = values.map((value, index) =>
    widthOf(String(typeof format === "function" ? format(value, index) : value)),
  );
  // Los de las puntas, además, no pueden salirse mucho de su tramo: se saldrían del lienzo.
  const ends = Math.max(widths[0] ?? 0, widths[count - 1] ?? 0);
  const whole =
    ends <= band + 2 * GAP &&
    widths.every((width, i) => i === 0 || ((widths[i - 1] ?? 0) + width) / 2 + GAP <= band);

  const dates = values.every((value) => typeof value === "string" && ISO_DATE.test(value));
  if (whole) return labels(0, "none", null);
  if (band >= MIN_BAND && !dates) return labels(0, "truncate", band - GAP);
  return labels("auto", "none", null);
}

function labels(
  interval: 0 | "auto",
  overflow: "truncate" | "none",
  width: number | null,
): CategoryLabels {
  return { xAxis: { axisLabel: { interval, overflow, width } } };
}

/**
 * La leyenda de un gráfico, en HTML (ADR 0194): cada nombre con la muestra de su color. Va fuera
 * del lienzo para que se parta en renglones en una celda angosta, se lea entera (`PART_NAME`) y la
 * encuentre un lector de pantalla. Los colores son los de la paleta de gráficos del tema, en el
 * mismo orden en que la capa los reparte y volviendo a empezar cuando se acaban.
 */
import { PART_NAME } from "./name";
import type { SeriesTone } from "./series";

/** El relleno de cada color de la paleta categórica, en su orden (`legend.test.tsx` lo compara). */
export const PALETTE_FILLS = [
  "bg-chart-1",
  "bg-chart-2",
  "bg-chart-3",
  "bg-chart-4",
  "bg-chart-5",
  "bg-chart-6",
] as const;

/** El relleno del color que la capa le da a la serie o al dato número `index`. */
export function paletteFill(index: number): string {
  return PALETTE_FILLS[index % PALETTE_FILLS.length] ?? PALETTE_FILLS[0];
}

/**
 * `details` acompaña a cada nombre con lo que el widget quiera decir de esa parte (su valor, su
 * parte del total), en el mismo orden; `null` o nada, solo el nombre. Con `list` va una parte por
 * renglón, con su detalle alineado a la derecha, como en una tabla corta.
 */
export function ChartLegend({
  names,
  details = [],
  list = false,
  lines,
}: {
  names: readonly string[];
  details?: readonly (string | null)[];
  list?: boolean;
  /** For lines: each swatch is a short stroke, drawn as its series is (ADR 0296). */
  lines?: readonly (SeriesTone | undefined)[];
}) {
  // Dos series pueden llamarse igual: la clave de cada una es su nombre y cuántas veces ya salió.
  const seen = new Map<string, number>();
  const items = names.map((name, index) => {
    const times = seen.get(name) ?? 0;
    seen.set(name, times + 1);
    const detail = details[index] ?? null;
    const tone = lines?.[index];
    const swatch =
      lines === undefined
        ? `size-2 shrink-0 rounded-pill ${paletteFill(index)}`
        : tone === "target"
          ? "w-3 shrink-0 border-t-thick border-dashed border-chart-guide"
          : `h-0.5 w-3 shrink-0 rounded-pill ${tone === "muted" ? "bg-chart-muted" : paletteFill(index)}`;
    return { key: `${name}\u0000${times}`, name, detail, swatch };
  });
  return (
    <ul
      className={`m-0 flex min-w-0 list-none gap-x-3 p-0 ${list ? "flex-col gap-y-2" : "flex-wrap gap-y-1"}`}
    >
      {items.map((item) => (
        <li key={item.key} className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className={item.swatch} />
          <span className={PART_NAME}>{item.name}</span>
          {item.detail === null ? null : (
            <span
              className={`numeric shrink-0 text-caption text-muted-foreground ${list ? "ml-auto" : ""}`}
            >
              {item.detail}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

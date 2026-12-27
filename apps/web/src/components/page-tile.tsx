import { LayoutDashboard } from "lucide-react";

/** Colores de la paleta de gráficos del tema. Las clases van enteras para que Tailwind las vea. */
const TINTS = [
  "text-chart-1",
  "text-chart-2",
  "text-chart-3",
  "text-chart-4",
  "text-chart-5",
  "text-chart-6",
] as const;

/**
 * El cuadrito de color con que se reconoce una página en la barra, el buscador y las listas. El
 * color sale de su dirección: la misma página lleva siempre el mismo.
 */
export function PageTile({ slug, large = false }: { slug: string; large?: boolean }) {
  let sum = 0;
  for (const char of slug) sum = (sum * 31 + (char.codePointAt(0) ?? 0)) % 9973;
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-theme bg-muted ${
        large ? "size-7" : "size-4.5"
      } ${TINTS[sum % TINTS.length]}`}
    >
      <LayoutDashboard className={large ? "size-4" : "size-3"} />
    </span>
  );
}

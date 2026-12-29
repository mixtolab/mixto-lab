import { tintOf } from "@mixto/widgets-kit/tint";
import { LayoutDashboard } from "lucide-react";

/**
 * El cuadrito de color con que se reconoce una página en la barra, el buscador y las listas. El
 * color sale de su dirección: la misma página lleva siempre el mismo.
 */
export function PageTile({ slug, large = false }: { slug: string; large?: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-theme bg-muted ${
        large ? "size-7" : "size-4.5"
      } ${tintOf(slug)}`}
    >
      <LayoutDashboard className={large ? "size-4" : "size-3"} />
    </span>
  );
}

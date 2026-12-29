import { tintOf } from "@mixto/widgets-kit/tint";
import { LayoutDashboard } from "lucide-react";

/**
 * The little colored square by which a page is recognized in the bar, the search box and the lists.
 * The color comes from its address: the same page always carries the same one.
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

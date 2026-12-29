import type { PageIcon } from "@mixto/core";
import { tintOf } from "@mixto/widgets-kit/tint";
import type { ReactNode } from "react";
import { COMMON_PAGE_ICON, PAGE_ICON_SHAPES } from "./page-icons";

/** A little square with a drawing, over a wash of its own color. */
export function Tile({
  tint,
  large = false,
  children,
}: {
  /** A text color of the palette. */
  tint: string;
  large?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-theme bg-current/14 ${
        large ? "size-7" : "size-4.5"
      } ${tint}`}
    >
      {children}
    </span>
  );
}

/**
 * The square by which a page is recognized in the bar, the search box and the lists. The color
 * comes from its address: the same page always carries the same one.
 */
export function PageTile({
  slug,
  large = false,
  icon,
}: {
  slug: string;
  large?: boolean;
  icon?: PageIcon | null | undefined;
}) {
  const Shape = icon ? PAGE_ICON_SHAPES[icon] : COMMON_PAGE_ICON;
  return (
    <Tile tint={tintOf(slug)} large={large}>
      <Shape className={large ? "size-4" : "size-3"} />
    </Tile>
  );
}

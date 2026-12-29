"use client";

// A client component because it draws an `<svg>`: React can write a server one in parts, inside a
// container whose `style` the content policy blocks (ADR 0147).
import { Cloud, Database, FileSpreadsheet, type LucideIcon, Plug } from "lucide-react";
import { type ReactNode, useId } from "react";

/** The frame every single-ink icon sits in, so a list of connectors reads as one set. */
function Plate({ tint, children }: { tint: string | undefined; children: ReactNode }) {
  return (
    <span
      aria-hidden
      className={`inline-flex size-8 shrink-0 items-center justify-center rounded-theme ${
        tint === undefined ? "bg-muted text-muted-foreground" : `bg-current/14 ${tint}`
      }`}
    >
      {children}
    </span>
  );
}

const FAMILIES = {
  sql: Database,
  tabular: FileSpreadsheet,
  api: Cloud,
} as const satisfies Readonly<Record<string, LucideIcon>>;

/**
 * A connector's drawing. The SVG comes from the connector, so it is only ever loaded as an image:
 * whatever it carries neither runs nor touches the page.
 *
 * An image cannot inherit the page's color, so `currentColor` inside it is always black. An icon that
 * uses it is asking for the interface's ink: here it is only the shape, and the theme paints it (ADR
 * 0294). An icon that does not use it brings its own colors, and they are left as they are.
 */
export function ConnectorIcon({
  svg,
  family,
  tint,
}: {
  svg: string | undefined;
  /** How its source is queried: the drawing of a connector that brings none. */
  family?: keyof typeof FAMILIES | undefined;
  /** A text color of the palette, for a single-ink icon; without it, the muted ink. */
  tint?: string | undefined;
}) {
  const mask = useId();
  if (!svg) {
    const Shape = family === undefined ? Plug : FAMILIES[family];
    return (
      <Plate tint={tint}>
        <Shape className="size-4" />
      </Plate>
    );
  }
  const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  if (/\bcurrentcolor\b/i.test(svg)) {
    return (
      <Plate tint={tint}>
        {/* An SVG mask and not a CSS one: that would need a `style` in the server's HTML, which the
            content policy blocks (ADR 0058). */}
        <svg viewBox="0 0 16 16" className="size-4" aria-hidden="true">
          <mask id={mask} mask-type="alpha">
            <image href={source} width="16" height="16" />
          </mask>
          <rect width="16" height="16" fill="currentColor" mask={`url(#${mask})`} />
        </svg>
      </Plate>
    );
  }
  return (
    // biome-ignore lint/performance/noImgElement: it is a data URI of an SVG, there is nothing to optimize.
    <img src={source} alt="" aria-hidden className="size-8 shrink-0" />
  );
}

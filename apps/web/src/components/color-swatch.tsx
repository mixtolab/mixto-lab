"use client";

/**
 * The swatch of a theme color. The color is the datum, not one written here: it goes as the fill of
 * a drawing and not as `style`, because the content policy does not let inline styles without a
 * nonce (ADR 0058).
 *
 * **It is client-side on purpose** (ADR 0147), even though it has no state. An `<svg>` written in a
 * server component may send its content in parts, and React writes the part that arrives late inside
 * an `<svg style="display:none">`, which the policy blocks. This way only the color and the classes
 * travel, and the drawing is built whole. Do not pass it elements (`children`) from the server.
 */
export function ColorSwatch({
  color,
  className,
  primitive = false,
}: {
  color: string;
  className: string;
  /** A swatch of the raw scale: its color does not come from the workspace theme. */
  primitive?: boolean;
}) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      data-primitive-swatch={primitive ? "" : undefined}
      className={`size-6 shrink-0 overflow-hidden border ${className}`}
    >
      <rect width="1" height="1" fill={color} />
    </svg>
  );
}

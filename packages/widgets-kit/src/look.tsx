/**
 * The mark of a name as whoever builds the page chose it (ADR 0311): the same drawing and the same
 * color wherever the name appears. It is an ornament: the name is always written beside it.
 */
import { Glyph } from "@mixto/ui";
import type { Accent } from "./choices";
import { lookOf, type NameLook } from "./names";
import { NameMark, tintOf } from "./tint";

export const ACCENT_TEXT: Readonly<Record<Accent, string>> = {
  chart1: "text-chart-1",
  chart2: "text-chart-2",
  chart3: "text-chart-3",
  chart4: "text-chart-4",
  chart5: "text-chart-5",
  chart6: "text-chart-6",
};

const colorOf = (names: readonly NameLook[], value: unknown, name: string) => {
  const look = lookOf(names, value);
  return look ? ACCENT_TEXT[look.accent] : tintOf(name);
};

const TILE = { small: "size-6", large: "size-7" } as const;

/** The drawing in a square of its own color, washed out. Without a drawing, the initials. */
export function LookTile({
  names,
  value,
  name,
  size = "large",
}: {
  names: readonly NameLook[];
  value: unknown;
  /** The name as it is written. */
  name: string;
  size?: keyof typeof TILE;
}) {
  const look = lookOf(names, value);
  if (!look?.icon) return <NameMark name={name} />;
  return (
    <span
      aria-hidden
      data-mark="tile"
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-theme before:absolute before:inset-0 before:bg-current before:opacity-15 ${TILE[size]} ${ACCENT_TEXT[look.accent]}`}
    >
      <Glyph name={look.icon} className={`relative ${size === "small" ? "size-3.5" : "size-4"}`} />
    </span>
  );
}

/** The drawing alone, for rows where a square would weigh too much. */
export function LookGlyph({
  names,
  value,
  name,
}: {
  names: readonly NameLook[];
  value: unknown;
  name: string;
}) {
  const look = lookOf(names, value);
  return look?.icon ? (
    <Glyph name={look.icon} className={`size-4 ${ACCENT_TEXT[look.accent]}`} />
  ) : (
    <LookSquare names={names} value={value} name={name} />
  );
}

/** Only the color: whose each thing is, when the name itself is already elsewhere. */
export function LookSquare({
  names,
  value,
  name,
}: {
  names: readonly NameLook[];
  value: unknown;
  name: string;
}) {
  return (
    <span
      aria-hidden
      data-mark="square"
      className={`inline-block size-2 shrink-0 rounded-theme-small bg-current ${colorOf(names, value, name)}`}
    />
  );
}

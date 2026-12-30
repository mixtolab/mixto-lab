import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LookGlyph, LookSquare, LookTile } from "./look";
import { GLYPHS, lookOf, MAX_NAMES, readLooks } from "./names";
import { GLYPH_VALUE_LABELS, LOOKS } from "./names-schema";

const names = readLooks([
  { value: "Coast", icon: "waves", accent: "chart2" },
  { value: "Annex", accent: "chart4" },
]);

describe("how a name looks (ADR 0307)", () => {
  it("reads the same as the schema, and drops what has no name", () => {
    const given = [{ value: "Coast", icon: "waves" }, { value: "7" }];
    expect(readLooks(given)).toEqual(LOOKS.parse(given));
    expect(readLooks([{ icon: "sun" }, { value: "" }, "x", null])).toEqual([]);
    expect(readLooks([{ value: "a", icon: "rocket", accent: "#ff0000" }])).toEqual([
      { value: "a", icon: null, accent: "chart1" },
    ]);
    expect(readLooks("Coast")).toEqual([]);
    const many = Array.from({ length: MAX_NAMES + 1 }, (_, i) => ({ value: `n${i}` }));
    expect(readLooks(many)).toHaveLength(MAX_NAMES);
    expect(LOOKS.safeParse(many).success).toBe(false);
  });

  it("finds a name by its value as it comes, also if it is a number", () => {
    expect(lookOf(readLooks([{ value: "7" }]), 7)?.value).toBe("7");
    expect(lookOf(names, "coast")).toBeNull();
    expect(lookOf(names, null)).toBeNull();
  });

  it("every drawing has its name in the editor", () => {
    expect(Object.keys(GLYPH_VALUE_LABELS).sort()).toEqual([...GLYPHS].sort());
  });

  it("draws the chosen drawing and color, and the initials of a name without one", () => {
    const tile = renderToStaticMarkup(<LookTile names={names} value="Coast" name="Coast" />);
    expect(tile).toContain('data-mark="tile"');
    expect(tile).toContain("text-chart-2");
    expect(tile).toContain("<svg");
    const initials = renderToStaticMarkup(<LookTile names={names} value="Annex" name="Annex" />);
    expect(initials).not.toContain("<svg");
    expect(initials).toContain(">A");
    // Without a drawing, the small mark is a square of its color.
    const glyph = renderToStaticMarkup(<LookGlyph names={names} value="Annex" name="Annex" />);
    expect(glyph).toContain('data-mark="square"');
    expect(glyph).toContain("text-chart-4");
    // One nobody chose keeps the color its text always gets.
    const square = (value: string, name: string) =>
      renderToStaticMarkup(<LookSquare names={[]} value={value} name={name} />);
    expect(square("X", "Harbor")).toContain("aria-hidden");
    expect(square("X", "Harbor")).toBe(square("Y", "Harbor"));
    const colors = new Set(["Harbor", "Annex", "Coast", "Valley"].map((n) => square("X", n)));
    expect(colors.size).toBeGreaterThan(1);
  });
});

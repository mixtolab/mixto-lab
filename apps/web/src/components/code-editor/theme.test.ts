/** What the code editors write can be read on the background it is written on. */
import { contrastRatio, factoryTheme, MIN_TEXT_CONTRAST, THEME_MODES } from "@mixto/core";
import { describe, expect, it, vi } from "vitest";
import { codeTheme } from "./theme";

// The theme is read as it is written, without an editor to put it on.
vi.mock("@codemirror/view", () => ({ EditorView: { theme: (spec: unknown) => spec } }));

type Rules = Record<string, { color?: string; backgroundColor?: string } | undefined>;
const rules = codeTheme("1rem", "2rem") as unknown as Rules;
const ROW = ".cm-tooltip-autocomplete > ul > li[aria-selected]";

/** `var(--mx-primary-foreground)` is the token `primaryForeground` of the theme. */
function token(value: string | undefined): keyof typeof factoryTheme.light {
  const name = /^var\(--mx-([a-z-]+)\)$/.exec(value ?? "")?.[1];
  if (name === undefined) throw new Error(`not a color of the theme: ${value}`);
  return name.replace(/-([a-z])/g, (_, letter: string) =>
    letter.toUpperCase(),
  ) as keyof typeof factoryTheme.light;
}

describe("the word that says what a suggestion is, on the chosen row", () => {
  const own = rules[`${ROW} .cm-completionDetail`] ?? rules[".cm-completionDetail"];
  const color = own?.color === "inherit" ? rules[ROW]?.color : own?.color;

  it.each(THEME_MODES)("reads well over the row in %s mode", (mode) => {
    const colors = factoryTheme[mode];
    const ratio = contrastRatio(
      String(colors[token(color)]),
      String(colors[token(rules[ROW]?.backgroundColor)]),
      String(colors.background),
    );
    expect(ratio).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });
});

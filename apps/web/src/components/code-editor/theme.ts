/**
 * The look of the code editors (the query of a dataset, the document of a page). The colors come
 * from the variables of the saved theme (`--mx-*`), the same as the rest of the interface: there
 * are no colors written here.
 */
import { HighlightStyle } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

/** With `framed` false, it goes flush: the border is set by the card that contains it. */
export const codeTheme = (minHeight: string, maxHeight: string, framed = true) =>
  EditorView.theme({
    "&": {
      backgroundColor: "var(--mx-background)",
      color: "var(--mx-foreground)",
      border: framed ? "1px solid var(--mx-border)" : "none",
      borderRadius: framed ? "var(--mx-radius)" : "0",
      fontSize: "var(--mx-text-body)",
    },
    "&.cm-focused": {
      outline: "var(--mx-border-focus-width) solid var(--mx-ring)",
      outlineOffset: "var(--mx-border-focus-offset)",
    },
    ".cm-scroller": { fontFamily: "var(--mx-font-mono)", minHeight, maxHeight },
    ".cm-content": {
      caretColor: "var(--mx-foreground)",
      padding: "calc(var(--mx-space-unit) * 2) 0",
    },
    ".cm-cursor": { borderLeftColor: "var(--mx-foreground)" },
    ".cm-gutters": {
      backgroundColor: "var(--mx-muted)",
      color: "var(--mx-muted-foreground)",
      border: "none",
    },
    ".cm-activeLine": { backgroundColor: "var(--mx-accent)" },
    ".cm-activeLineGutter": { backgroundColor: "var(--mx-accent)" },
    // The selection cannot be the same color as the active line: what is selected would not be
    // seen.
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
      backgroundColor: "color-mix(in srgb, var(--mx-primary) 30%, transparent)",
    },
    ".cm-placeholder": { color: "var(--mx-muted-foreground)" },
    ".cm-tooltip": {
      backgroundColor: "var(--mx-surface)",
      color: "var(--mx-surface-foreground)",
      border: "1px solid var(--mx-border)",
      borderRadius: "var(--mx-radius)",
    },
    ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
      backgroundColor: "var(--mx-primary)",
      color: "var(--mx-primary-foreground)",
    },
    ".cm-completionDetail": { color: "var(--mx-muted-foreground)", marginLeft: "0.5rem" },
    // The muted color is made for quiet backgrounds: on the chosen row it takes the color of the row.
    ".cm-tooltip-autocomplete > ul > li[aria-selected] .cm-completionDetail": { color: "inherit" },
  });

export const codeHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--mx-chart-1)", fontWeight: "600" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--mx-chart-3)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--mx-chart-4)" },
  { tag: [tags.lineComment, tags.blockComment], color: "var(--mx-muted-foreground)" },
  { tag: [tags.typeName, tags.standard(tags.name)], color: "var(--mx-chart-2)" },
  { tag: tags.propertyName, color: "var(--mx-chart-1)" },
]);

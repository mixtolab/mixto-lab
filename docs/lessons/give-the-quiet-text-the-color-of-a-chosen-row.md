# Give quiet text the color of the row when the row is chosen

Date: 2026-12-31

**What happened.** In the suggestions of the formula editor, the word that says what each one is could
barely be read on the chosen row. The query editor shares the style and had the same.

**Cause.** The quiet color was set on the word itself, so it did not change when the background of its
row became the primary color. No theme promises that pair can be read.

**Since then.** On the chosen row the word takes the color of the row. When a background changes with a
state, look at every color set on something inside it.

**Guarded by.** `apps/web/src/components/code-editor/theme.test.ts`.

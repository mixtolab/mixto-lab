# 0276. A saved theme remembers on which factory theme it was made

Phase and task: -

Date: 2026-12-28. Status: accepted. Another pending item; the option ("freeze the base") was chosen by the team on
27-Dec-2026. Changes points 2 and 3 of [ADR 0141](0141-design-system-and-theme-loading.md) and
point 2 of [ADR 0213](0213-the-factory-theme-moves-to-the-new-base.md). Changes a saved
schema: the theme goes up to version 5. Touches sensitive paths (`packages/core/schemas`).

## What was happening

A theme is saved as what it changes with respect to the factory one, and did not say from which. If the app brought
another factory theme without raising the version of the document, a workspace that had changed a color saw
that color mixed with new values nobody chose, and some texts could stop being readable. The
conversions from version 2 to 3 and from 3 to 4 avoided it by saving the whole theme, but only
when the factory theme changed together with the version. Besides, a theme saved whole could no longer
ever move to the new one.

## Decision

### 1. The changes go with their base

Version 5 saves `{ custom: { base, …changes } }`. `base` is the number of the factory theme on
which they were made. The theme is always drawn on that one, until someone accepts another.

Without `custom`, nobody chose anything and the workspace follows today's factory theme, as until now.
The shape does not let one save a change without saying its base.

### 2. The factory themes have a number and, once published, do not change

`FACTORY_THEMES` keeps them: 2 is Tinta, 3 the base of ADR 0198 and 4 today's (ADR 0222). To change
any factory value a number is added and `CURRENT_FACTORY_THEME` is raised; a new version of the
document is not needed. `theme-factory.test.ts` compares each one with its frozen copy in
`packages/core/factory-themes`, and with who follows whom (`COLOR_FOLLOWS`): changing a published
value, also through a color of the raw scale, makes the test fail. That folder enters the list
of sensitive paths.

### 3. The conversion from 4 to 5 does not change how any theme looks

- Without changes: it stays without changes.
- With some changes: its base is 4, which was that of version 4.
- Whole (what the previous conversions left): it is looked up which factory theme it came out of, which is the
  one that leaves the fewest changes, and what differs from it is saved.

What is assumed in the last case is that a value equal to that of its base was not a choice, the rule
of ADR 0141. If it was, it is not noticed until someone accepts a new theme: then that value changes, and the
screen shows it beforehand. If the base were chosen wrong, the theme would look the same, because what is missing
stays written.

### 4. Accepting the new one is a step taken by a person

In Appearance, whoever can edit it sees that there is a new factory theme, which texts would be left under
4.5 of contrast, with today's value and the one they would have, and each value that changes. On accepting, the
changes of the workspace are kept and only the base changes. It stays in the audit
(`theme.factory_accepted`) with the whole theme from before.

- It holds only for what the person looked at. If the saved theme or the factory one changed in the meantime,
  nothing is saved and it is said.
- A theme with texts that could not be read **can be accepted anyway**: a warning is given and the person decides. That such
  a theme not be published is a rule of the theme editor (F3).
- It is not offered if it would look the same, nor if the theme was not read whole: accepting it would delete what was not
  understood.

### 5. A base that the app does not know

A newer app saved it. The changes of the workspace are seen on today's factory theme, a warning goes
to the log and accepting nothing is offered. What is saved is not touched, and on going back to the new app it looks
as before.

### 6. Contrast is measured in a single place

The measure and the list of pairs moved from the factory theme test to `theme-contrast.ts`, which
the test and the screen use. Now it also measures `oklch()` and colors with transparency. If the background of
the screen is transparent it cannot be known, and "sin medir" is shown instead of passing it as good.

## What it does not cover

- The text scale, the weight of the figures and the component measures are not in the theme: they keep
  changing for everyone (ADR 0222).
- There is no button to go back after accepting; it arrives with the theme versions (F3, task 18).
  Meanwhile, what was before is in the audit.

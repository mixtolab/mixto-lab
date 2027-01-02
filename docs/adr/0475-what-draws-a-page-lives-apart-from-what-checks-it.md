# 0475. What draws a page lives apart from what checks it

Date: 2027-01-02. Status: accepted. It goes on from [ADR 0350](0350-the-chart-library-is-downloaded-by-parts.md).

## Context

Whoever looks at a published page downloads the code that draws it. 65 kB of the 526 of a page with one line were the checks of the
documents, which only whoever writes or saves one needs. They came with a few constants and two functions of color that lived in
the same modules, and because `@mixto/core` did not say whether loading its modules does something.

## Decision

- **A module of `@mixto/core` that a page needs to be drawn does not import the library of the checks**, nor another module that
  does. The colors of a chart (`chart-theme`), the contrast of two colors (`color-contrast`) and the limits of a format (`format`)
  live apart, and the schemas take them from there, never the other way round.
- **`@mixto/core` and `@mixto/widgets` declare that they have no effects on loading**, so what nobody asks for stays out. A module of
  theirs that did something on being loaded would be left out without notice: what has to run is called.
- **The limit of what a page downloads goes down with it**, to 485 kB, and the walk looks for the library of the checks by name.

## Options that were left out

- Raising the limit. It hides what is growing, and this had been inside for as long as the limit.
- A door of the package for each thing (`@mixto/core/chart-theme`). Whoever imports would have to know which one weighs.

## Consequences

- A page with one line went from 526 to 461 kB; before this branch it was 517.
- A constant shared by a schema and by a page goes to a module without schemas, even if it is only one.

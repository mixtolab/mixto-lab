# 0294. A connector icon that uses `currentColor` is painted by the theme

Phase and task: F1 · 6

Date: 2026-12-28. Status: proposed.

## Context

A connector can declare an icon, an SVG as text. The app shows it only as an image, so nothing it
carries runs or touches the page (ADR 0058). An image does not inherit the color of the page:
`currentColor` inside it is always black. Two connectors draw with it, and in the dark theme their
icons could not be seen: their contrast with the background was 1.2 to 1. ADR 0027 had left this open.

## Decision

- **An icon that uses `currentColor` is a shape, and the theme paints it.** It goes in the same frame
  and with the same color as the common icon of a connector without one. The connector's image is the
  mask of a rectangle filled with the text color, so it follows any theme, light or dark, without the
  connector knowing about it.
- **An icon that does not use it brings its own colors**, and it is shown as it is. Whoever writes the
  connector checks that it can be seen on both backgrounds.
- **An icon is one or the other.** If it mixes `currentColor` with other colors, it all comes out in the
  color of the text.
- **The mask is an SVG one, not a CSS one.** The CSS one would need a `style` attribute in the HTML that
  the server writes, and the content policy blocks it. The policy does not change: the connector's SVG
  is still loaded only as a `data:` image.
- **The icon is a client component**, like every other drawing in the app (ADR 0147).

## What was discarded

- **Putting the SVG inside the page**, which would inherit the color: it would run inside the page.
- **Writing the theme's color into the SVG on the server**: the theme has a light and a dark version and
  the browser chooses, so two images would be needed, and the connector's text would have to be edited.
- **A light background behind every icon**: it is a fixed color that no theme decides, and a light icon
  would then disappear.

## How it is checked

A walkthrough measures, on the screen, the contrast of the icons in the list, the detail and the
gallery, in light and dark, and requires the 3 to 1 that WCAG asks of a drawing. It fails with the
previous version.

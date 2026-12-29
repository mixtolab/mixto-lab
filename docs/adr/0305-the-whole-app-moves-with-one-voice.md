# 0305. The whole app moves with one voice

Date: 2026-12-29. Status: proposed. Asked by the team: outside a published page nothing moved, and in
it the ring and the bars came out at once.

## Context

ADR 0302 brought in the content of a cell. Two things were left:

- **Only the lines were drawn.** Whoever watches the size of a chart is told of it as soon as it
  starts watching, though nothing changed. The chart measured itself again and the library ended
  what it was drawing, in its first frame. It had been corrected for the lines and not for the rest.
- **The rest of the app jumped:** a screen, a menu, a tab, the sidebar. Not even the colors of a
  button had a transition.

## Decision

- **Each chart opens along the axis it is read by.** Standing bars, from left to right; lying ones,
  from top to bottom; each from its base. A stack opens as one bar. A ring closes in a single turn
  and each line of its list arrives when the turn gets to its part. A heat map, from left to right.
- **A chart is not measured again if its size is the same.** This is the cause of the first point,
  and it holds for every chart.
- **The point that leads a line reads how far the line is** and has no clock of its own: that one
  started a frame later, and the point trailed behind.
- **A screen marks its blocks with `data-enter="panel"`** and the lines of its lists with `row`.
  `ScreenEntrance`, once in the shell, brings them in: 8 px up, the first four one after the other.
  It plays once per address, and what stays from one to another, as the tabs of Settings, does not
  repeat. Searching, sorting, filtering or changing page in a list moves nothing.
- **The first screen is moved by the style sheet.** It comes drawn from the server: hiding it from a
  script to bring it in would be a blink.
- **The waiting shape waits.** A screen that is there at once does not show it: grey blocks for an
  instant are a blink.
- **The mark of what is chosen slides** from the former option to the new one, in tabs, segments and
  the sidebar. It is the `::before` of the chosen option, drawn where it ends up.
- **A menu is born from its button and closes at once.** While it went away it would keep the focus,
  and the next one opened in that time would close on its own. A dialog and a side panel, that comes
  from its edge, do leave with a short movement. A pressed button gives a little.
- **The ring of the focus never has a transition:** it is there at once.
- **The sidebar changes width in one go and glides.** The page is laid out once: charts and tables
  are not measured on every frame.
- **Every time is written once.** How long the interface takes to answer is in the theme
  (`durationScale`, `easingScale`), with all of it at zero with reduced motion (ADR 0141). When each
  piece of an entrance has its turn is in `packages/widgets-kit/src/entrance.ts`, which takes its
  curve from the theme.
- **Everything ends before a second,** however late its turn: a turn that would end later comes
  sooner. The rows of a list share the same time, so a short list is seen arriving one by one and a
  long one does not take longer.

## Consequences

A new screen gets its entrance by marking its blocks. The panels, the header of a page and the bar of
a list already carry their mark.

## Not decided

- What was left open in ADR 0302 about the wait between two values of a variable.
- The inside of the editor. Only its opening moves.

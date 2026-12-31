# 0305. The whole app moves with one voice

Phase and task: The team, 29-Dec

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

- **Short and quiet, and always the same few movements.** A block rises 8 px and appears (360 ms),
  the first four one after the other (0, 35, 70 and 100 ms) and the rest with the fourth. A tab
  brings its content in 260 ms. A bar grows from its base in 800 ms. A point pops in 420 ms.
- **Each chart opens along the axis it is read by.** Standing bars grow upward from their base, lying
  ones to the right; the first ones, one after the other. A stack grows as one bar. The cells of a
  heat map rise column by column. A ring closes in a single turn and each line of its list arrives
  when the turn gets to its part.
- **A chart is not measured again if its size is the same.** This is the cause of the first point of
  the context, and it holds for every chart.
- **If the library draws again in the middle, its parts are looked for again.** It may have put
  others in their place, and those would be seen at once.
- **The point that leads a line reads how far the line is** and has no clock of its own: that one
  started a frame later, and the point trailed behind.
- **A screen marks its blocks with `data-enter="panel"`** and the lines of its lists with `row`.
  `ScreenEntrance`, once in the shell, brings them in. It plays once per address, and what stays from
  one to another, as the tabs of Settings, does not repeat. Searching, sorting, filtering or changing
  page in a list moves nothing.
- **The first screen is moved by the style sheet.** It comes drawn from the server: hiding it from a
  script to bring it in would be a blink.
- **The waiting shape waits.** A screen that is there at once does not show it: grey blocks for an
  instant are a blink.
- **The line under the chosen tab grows in its place.** Segments and the sidebar only change color.
- **What opens over the page comes in short and closes at once:** a menu from its button (160 ms), a
  dialog (260 ms), a side panel from its edge (340 ms). While it went away it would keep the focus,
  and the next one opened in that time would close on its own.
- **What is touched answers:** a pressed button gives to 0.97 and a checkbox to 0.88; the knob of a
  switch goes a bit past its place; a card that takes somewhere rises 2 px under the pointer.
- **The ring of the focus never has a transition:** it is there at once.
- **Every time is written once.** How long each movement takes is in the theme (`durationScale`,
  `easingScale`), with all of it at zero with reduced motion (ADR 0141). When each piece of an
  entrance has its turn is in `packages/widgets-kit/src/entrance.ts`.
- **Everything ends before a second,** however late its turn: a turn that would end later comes
  sooner.

## Consequences

A new screen gets its entrance by marking its blocks. The panels, the header of a page and the bar of
a list already carry their mark.

## Not decided

- What was left open in ADR 0302 about the wait between two values of a variable.
- The inside of the editor. Only its opening moves.

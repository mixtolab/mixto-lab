# 0355. The light comes in through the arches of the logo

Date: 2026-12-31. Status: accepted.

## Context

The screens outside a workspace (first run, sign-in, invitation, recovering the password) were a card
in the middle of an empty page. They are the first thing anyone sees of an installation, and they said
nothing of it.

Several backgrounds were drawn and turned down before this one, for the same reason: they were
ornaments of many colors laid behind the card, and could have been of any product.

## Decision

The form rests on a wall, without a card. Beside it, or below it on a narrow screen, the wall is
opened by a row of arches with the proportions of those of the logo, and the light that comes through
them falls on the floor. The arches change height slowly and take turns, like bars.

- **One idea, one material, one color.** The wall is the background of the theme and the light is the
  color of its first series. There is nothing else to configure and no value of its own.
- **The light is seen in the color of the theme, not in a brighter one.** By day a dark green gives dark
  green glass, and with ink the arches are black. At night the glass is what lights the room, so it
  keeps its tone and a color that already shines a lot, such as white, gives less.
- It is night when the wall is dark, whatever the mode says: a theme can be dark in both.
- **The heights are made up and carry no figure**, so nobody takes them for their data.
- Each pixel is solved by formula in a single pass of WebGL2, with no library, no image and no model to
  download. A point of the floor is lit if the line from it to the sun crosses the wall through an arch.
- **The form comes first.** The page arrives whole from the server; the drawing is downloaded apart
  afterwards, and turning it on only changes classes, so what is being typed stays.
- **It can be stopped**, with a button. It stops by itself when the tab is hidden and after a minute
  without anyone touching anything. Whoever asked the system for less motion gets it still, without
  the button.
- After a second and a half without the pointer moving, half of the frames are drawn. On a slow
  computer the picture gets softer before it gets jerky.
- **Without WebGL2, or with a graphics card imitated by the processor, the card in the middle stays.**

## Consequences

On a computer that cannot draw it the form moves to the middle once, when that is known: the server
cannot know it before. The other way round everyone else would see it move.

The walkthroughs run on machines without a graphics card, so `e2e/public-backdrop.spec.ts` says in each
one whether the browser can draw it. The rest of the walkthroughs see the card.

It is not a setting of the installation. If one is asked for, it goes with the theme.

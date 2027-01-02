# 0459. A widget asks for its data when it is drawn

Date: 2027-01-02. Status: accepted. It changes the single request of the viewer
([ADR 0166](0166-the-page-viewer.md)) and completes which widgets are asked for again
([ADR 0178](0178-page-variables-in-the-address.md)).

## Context

A page asked for the data of all its widgets when it opened, also those in tabs that nobody had opened. Only the open tab was
drawn. In a page with five tabs over four million rows, whoever went to the fourth one waited 19 seconds, because its
queries were behind those of the first three. And a source that charges for each reading charged for all of them.

## Decision

- **A widget asks for its data when its cell is on the page.** What a closed tab holds is not there, so it is not asked for until the
  tab is opened. Those that are seen together still go in a single request.
- **The viewer does not know what hides them.** It is told by the cells. A container of another kind, also one from outside, gives the
  same without saying anything.
- **What was asked for is kept.** Coming back to a tab asks for nothing, unless a control it depends on changed meanwhile.
- **A container loads its code at once**, without waiting to be near the screen: until it is drawn, nobody knows what of its own is
  seen.
- **The time a page took and the age of its data are those of what is in sight.** The line under the title says the oldest of what
  is being looked at, and not of what is in another tab.

## Options that were left out

- Asking for everything, with the open tab first. It is as fast for whoever looks, and the source still reads what nobody is
  going to see.
- Asking for the other tabs when the open one has arrived. The same, a little later. Someone may want it for a source that does not
  charge, and then the page would say so.
- Cutting what was asked for when its tab is closed. Going back and forth would read the same several times, and the source
  charges for what it began.

## Consequences

- The first time a tab is opened, its data are seen arriving.
- What the editor warns of a widget because of its data is said once its tab has been opened.
- The times kept of each page go down in those with tabs: the two are not the same measurement.

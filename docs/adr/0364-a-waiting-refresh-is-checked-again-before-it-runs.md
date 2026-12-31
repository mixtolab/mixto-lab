# 0364. A waiting refresh is checked again before it runs

Phase and task: maintenance, part of #14.

Date: 2026-12-31. Status: accepted. It changes one of the things assumed in
[ADR 0111](0111-serve-and-refresh-and-the-catalog-in-the-editor.md): that a refresh waiting in the queue
runs the old text when a new version is published.

## What was happening

A stale result is delivered and its refresh waits in the query queue, with the text of the version it
was asked for sealed inside. When its turn came only the limits were compared. So it went to the source
even if the dataset had turned "serve and refresh" off, or had published another version. With the
option off nobody is served what has expired, and after publishing nobody reads the old version's key:
in both cases the source did work that nobody had asked for any more, and on some sources that is paid.

## Decision

When its turn comes, a refresh looks at the dataset as it is. It ends without running, like the other
refreshes with nothing to do, if the option is off or if the published version is not the one it carries.

- **The option is read from the dataset and its policy**, not from whether whoever runs the queue can
  ask for more refreshes.
- **Turned off and on again before it runs, it refreshes.** What counts is how things are at its turn.
- **A version saved without publishing changes nothing.**
- **A manual invalidation is as before:** a waiting refresh runs and saves the new result.

A skipped refresh leaves no row in the history.

## What stays open

A refresh already reading from the source is not stopped. It saves under the old version's key, or a
copy that is not delivered while the option is off.

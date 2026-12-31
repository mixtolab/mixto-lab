# 0353. Before publishing, the editor lists what changes

Date: 2026-12-31. Status: accepted.

## Context

Publishing replaces what everyone sees, and nothing said what was about to change
([#58](https://github.com/mixtolab/mixto-lab/issues/58)). A version number does not tell, and the code
of two versions is not something whoever builds by clicking can compare.

## Decision

While the page is published and the editor holds something else (unsaved changes, or a later saved
version), a button lists the differences between the published version and what is written: the page
header, each widget added, removed or changed (with which parts), datasets, data models, filter values,
and the order of the widgets in the code.

The comparison is made in the browser, over both documents in today's format. It is not read from the
operations of `diffPages` ([ADR 0257](0257-the-changes-of-a-page.md)): a widget with many changes goes
there as one removed and one added, and for whoever looks it is the same widget.

It only informs. Publishing works as before.

## Consequences

- With unsaved changes the list includes them, and says so; publishing still asks to save first.
- Publishing an older version from the list of versions is not compared.
- The parts of a widget are named broadly (data, options, position): it does not say the old and the
  new value.

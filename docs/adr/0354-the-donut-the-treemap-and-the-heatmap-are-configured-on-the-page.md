# 0354. The donut, the treemap and the heatmap are configured on the page

Date: 2026-12-31. Status: accepted.

## Context

[ADR 0329](0329-a-chart-is-configured-on-the-page.md) left the panel to be declared type by type
([#58](https://github.com/mixtolab/mixto-lab/issues/58)). The donut, the treemap and the heatmap had
none: on screen only their title could be changed. All their options have a control already, except the
text under the total of the donut, which is a text or nothing, and nothing means «Total».

## Decision

- Each of the three declares its `panel`. It is not part of the frozen copy of a version, so no type
  gets a new version and no saved page changes.
- A text that may be left out (`string | null`, factory `null`) is a text box. Empty is the factory
  value, so nothing is written. With another factory value an empty box could not tell «none» from an
  empty text, so there is still no control for it.

## Consequences

- The second level of a treemap is changed on screen when the page has one, but adding it is still done
  in the code: the panel only adds fields to the slot that is configured one by one.
- The other types without a panel follow one by one.

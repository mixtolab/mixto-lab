# 0337. The viewer of a published page has no size cap

Date: 2026-12-30. Status: accepted. Decided by the project's owner.

## Context

A browser test failed if the first load of the viewer of a published page went over 200,000 bytes
compressed ([ADR 0166](0166-the-page-viewer.md)). It was at 199.9 kB, so almost any change to what a
reader sees turned the check red and could not go in.

## Decision

The cap is removed. The test still writes the weight in its output, as a figure to look at.

What is still checked is what does not depend on a number: no widget and no menu is downloaded before
it is needed.

## What it costs

A page can get heavier, and slower to open on a phone or a poor connection, without any check saying
so. Whoever wants to know looks at the figure in the output of the test.

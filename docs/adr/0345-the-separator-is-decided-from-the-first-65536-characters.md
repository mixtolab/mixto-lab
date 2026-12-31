# 0345. The separator of a file is decided from its first 65,536 characters

Phase and task: Fix

Date: 2026-12-31. Status: accepted.

## What was happening

The sample used to find the separator was every chunk received until it passed 64 KB. A file that
arrived in one chunk was looked at whole: the same content could give another separator by another
path, and the four readings of a 32 MB file held the process for more than two seconds before the
first row. A first row cut inside quotes counted for no separator, so the comma was taken, or the
text inside the quotes decided.

## Decision

The sample is exactly the first 65,536 characters, however the file is split. When it holds no whole
row, a separator that stops inside a quoted value after other values is preferred over any reading of
a single row: the quote opened right after it. Two rows that agree still say more.

Reading more until a whole row appears was not chosen: a quote that never closes would make the
sample the whole file.

## What is assumed, and what happens if it fails

That the first 65,536 characters tell the separator. A file whose separator only shows later is read
with the comma, and the separator can be chosen by hand. A quote at the very start of the file, cut
inside, says nothing: the comma is taken, as before.

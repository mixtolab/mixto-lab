# 0256. The model editor on screen

Phase and task: F5a · 5

Date: 2026-12-27 (first public version; the day it was written was not recorded).
Status: not recorded when it was written.

## Context

Task 5 of F5a asks for a screen for building the model (data, joins, breakdowns, metrics and
calendar) without knowing how to program, with join suggestions that are never applied by themselves.

## Decision

1. The internal name of each piece comes from the title the person gave it and does not change on changing it: the
   pages and formulas name it that way.
2. Joins are suggested when two tables have a column of the same name and type and that column
   is the key of the target one, or the target one is a list without a date. They are only added on choosing them.
3. A metric is built by aggregating a column; the formula is the second option. What the form
   does not show of a saved measure (currencies of several columns, a column of another table) is kept.
4. As tables only the datasets that can later be saved are offered: published, on
   connections that the person sees whole and without a filter by whoever asks.
5. A piece that another uses is not removed: the screen says which ones.
6. The calendar starts with the zone and the first day of the workspace, in view and changeable; nothing is
   left fixed in the code.

## What is left for later

Exchange rates, hierarchies, fixed values for the parameters of a dataset, keys of several
columns, the verified mark and the history of a metric. A model that already has them
keeps them on editing it.

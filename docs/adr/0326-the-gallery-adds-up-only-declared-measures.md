# 0326. The gallery adds up only what the dataset says is a measure

Date: 2026-12-30. Status: proposed (issue #85).

## What was happening

The gallery proposed the first numeric column of the dataset as the value of a new widget. With `id`
first, an indicator came with the sum of the identifiers, and nothing said the figure meant nothing.
The gallery only received the name, the type and the label of each column. And the role of a column
could not settle it alone: every number starts with the role `measure`.

## Decision

A column is proposed as a value without asking only if it is numeric, its role is `measure`, it is
not shown as `plain` (a year, a code), and either it is `decimal` or `float`, or it is an `integer`
with a number format, decimals or a unit declared. A number is proposed as a category only if its
role is `dimension`, and after the columns that are not numbers.

When no column qualifies, the slot stays empty and the gallery offers the list of columns to choose
from. A column the person chooses is grouped where the slot allows it and the column is not a
declared measure.

No column name is looked at.

## What it costs

A whole-number column with nothing declared (a count of units, say) is no longer filled in: the
person chooses it, or declares its format in the dataset once. It is the price of not being able to
tell it from an identifier. A `decimal` identifier with nothing declared would still be proposed.

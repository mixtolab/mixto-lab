# 0261. A figure that comes out of a division is written short

Phase and task: Formats

Date: 2026-12-27. Status: proposed. It refines ADR 0164 for averages and ratios.

## Context

Without chosen decimals, a number is written with those it brings (ADR 0164). An average of an
integer column brings those of the division: `15.189,660119047619` in the row, the card and the table,
split into two or three lines. The same for a calculated ratio or share. And the "vs …" of
a change, with a long figure, went out of the column of its indicator.

## Decision (proposal)

- The column of a result says whether its figure comes out of a division (`WidgetColumn.divided`): an
  average, a ratio, a share and the running total of one of them. The server knows it by the
  shape that was asked for (`dividedColumns`), not by the name or by the values.
- Without chosen decimals, that figure goes with at most two; if it does not reach one, with three
  significant digits, so that a small value does not read as zero. In a percentage what is read is measured.
  An amount uses those of its currency, as before.
- Whoever chooses decimals, in the dataset or in the widget, rules.
- It is applied in `resolveFormat`, which all the widgets and charts go through (`short`).
- In a chart, what is short is the datum (point, label, tooltip). What is read on a scale
  (marks, pointer, lines and the color scale) carries the digits the scale asks for: short, two
  close marks would say the same.
- Cells break a long word (`break-words`), and the "vs …" of a change can
  shrink.

## What stays the same

A column that the source already delivers computed (an `avg()` written in the dataset query) is a
datum: it is written with what it brings, and its decimals are chosen in the dataset. The engine cannot know
that it came out of a division.

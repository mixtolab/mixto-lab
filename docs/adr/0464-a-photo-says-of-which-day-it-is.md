# 0464. A photo says of which day it is, and the notices of a widget share a line

Date: 2027-01-02. Status: accepted. It completes how a widget asks a model
([ADR 0246](0246-widgets-ask-the-model.md)).

## Context

A figure read from a photo of each date (a stock, a balance, the people of a team) said «from the latest snapshot available»,
and not of which day, which the engine already knew. Somebody who chooses December and reads 313.205 needs to know that it is the
photo of the 25th. Each notice also took a line of its own over what it speaks of: a page with three widgets over photos had four
lines of gray text, all the same.

## Decision

- **The result of a widget brings the days of its photos** (`photos`), and the cell writes them as the workspace writes its dates.
- **Cut by a date, it brings none**: each row is of its own photo, and the text says that.
- **What is said of the figures goes one after the other**, and takes another line only when it does not fit.
- The texts name no subject: a photo may be of anything.

## Consequences

- Who cannot see the column of the date is still told nothing: the engine does not give that notice.

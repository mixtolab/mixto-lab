# 0306. The home says how things are

- State: accepted
- Date: 2026-12-29

## Context

The home was a greeting, three steps and counts of what exists. Once the first page is made, nobody
learns anything there: to know a figure, whether the data is up to date or what was left unpublished,
one has to open each thing.

## Options

1. **Recent pages as cards with a small chart each.** It fills the screen and says little: seven lines
   without an axis are not compared with each other.
2. **A home each person arranges.** It asks for work before giving anything.
3. **Tables of the pages, of the data and of what to review.** It was built and taken out: everything
   weighed the same, and the data that is well said nothing.
4. **One page in sight, the others in a list, and what needs someone with the button that solves it.**

## Decision

Option 4. The home answers two questions: how is it going, and what do I have to do.

- **A sentence says both** under the greeting: the change of the first figure and how many things are left.
- **One page is in sight**, with up to four figures and one chart. Touching a figure changes the chart;
  touching another page of the list puts it there. It opens with the first page with several figures,
  favorites first.
- **The figures are those of the first indicator widget of the page**, as it opens. Nothing is declared
  apart. The app knows it by the category of the type and not by its name, and asks for it after drawing
  the home, through the same door as the viewer: same permission, same cache.
- **The chart is the `trend` shape the widget already brings.** The bars behind are the same page asked
  for again with the dates it is compared with, and only for the one in sight. They are drawn if both
  sides have the same number of dates; if not, they would not match.
- **What is left to do is solved there**: publishing a page and reading a saved copy again happen without
  leaving the home, through the doors that already existed. What cannot be solved in one click opens its
  place.
- **What is well is not listed.** A dataset only shows up when it stopped or is late; the state of a
  page, when it has something to publish.
- **Each block has its own permission.** Drafts, who saved a page and the activity are for whoever edits;
  the data, for whoever queries. Whoever only reads sees the published pages and their figures.
- **A dataset is «stopped» if its last read from the source failed**, and «late» if its saved copy is
  older than what is expected of it. Attempts of a draft do not count: nobody depends on it.
- **The activity is read from the audit log**, only what creates, changes or publishes something that
  still exists. What one person does in a row to the same thing is told once.
- **Without pages, the home is where to start**: the sources to connect, the sample (ADR 0304) and the
  steps of ADR 0127. The steps go away with the first page.
- **A page can have an icon**, out of a fixed list, chosen when creating or renaming it. It is saved by
  name; the database checks its shape and not the list, so that adding one is not a migration. One that is
  no longer in the list is drawn as the common one. Changing it saves no version of the page.

## What is missing

- The bars of the period before need the page to go by one date variable. A page that compares another way
  is drawn without them.
- The figure is asked with the values the page opens with, not with those each person last chose.
- With `QUERY_MAX_ROWS` too low to compare, the figure is shown without its change (as in ADR 0304).
- The first figure of a page of the declared model (`modelData`) is asked for the same way, and has not
  been tried with a large one.

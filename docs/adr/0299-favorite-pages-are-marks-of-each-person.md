# 0299. Favorite pages are marks of each person

Phase and task: The team, 28-Dec

Date: 2026-12-28. Status: proposed. Asked by el equipo with the five features of the approved sample. It is the first part of F3, task 38; recent pages and a home page of one's own are
not in it.

## Context

The sample has a «Favorites» group in the sidebar.

## Decision

- **A mark per person and page** (`user_page_favorite`, migration 0051). Nobody sees anyone
  else's. It goes with the page and with the person.
- **A mark grants nothing.** Only a published page one may open can be marked, and every list
  starts from the pages the person may open.
- **A star next to the title** marks and unmarks.
- **The sidebar lists the favorites** in place of the pages, as the sample does. With none marked
  it lists the pages, as before. The list of pages, the phone's way in, shows favorites first.

## Not decided

An order chosen by the person, and favorites of other things than pages.

# 0436. A page is put in order on the screen

Date: 2027-01-02. Status: accepted. It completes moving and resizing a widget
([ADR 0352](0352-a-widget-is-moved-and-resized-on-the-drawn-page.md)) and what is configured in a panel
([ADR 0329](0329-a-chart-is-configured-on-the-page.md)).

## Context

A page of a business has more than one screen can hold, and it is read in parts: the whole, the shops, the brands, the stock. The
tabs for it were there and the gallery added them. But to name them, to have more than one, to put a chart in one of them and
to take a chart out of the page, the only way was to write the document. Whoever does not write code had a page with one
long column, and every mistake stayed in it.

## Decision

- **What a container holds is named in its panel.** A type already says in which option its areas are. The panel
  lists them with their name and their order, and adds and removes them. What identifies each one is not seen: the editor writes it.
- **Every widget says where it goes**: on the page or in an area of a container. It is asked only if there is a container. A bar
  of controls is offered only to a control, and a container goes in none.
- **What is added goes where one is looking**: with the chosen widget, or in the open tab.
- **A widget is taken out with a button, without asking first.** It is undone like any other change.
- **Nothing that was not asked for is lost.** A tab that is removed leaves what it had in the one before it, and a container
  that is removed leaves it on the page. What a container holds is never narrowed to put something beside it.
- **A filter nobody can change any more does not stay.** With a control, what it filtered stops being filtered, and the data
  only it used stop being asked for.

## Options that were left out

- Dragging a chart onto the name of a tab. It is the quickest with a mouse, and it can be added over this. It could not be the only
  way: neither a keyboard nor a phone has it.
- Removing what a tab had along with it. It is one click away from losing an afternoon of work.
- A list of every widget of the page as a tree. With names and areas in sight it repeats what the page already shows.

## Consequences

- A type whose areas are in an option shows them in its panel without writing anything for it.
- The code of the page is still the only way to put a container inside another.

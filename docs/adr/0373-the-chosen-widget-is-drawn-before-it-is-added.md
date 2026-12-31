# 0373. The chosen widget is drawn before it is added

Date: 2026-12-31. Status: proposed (issue #134, first part).

## What was happening

A chart was chosen from a list of names and descriptions, and was seen only once it was added, which
saves a version of the page.

## Decision

Once the form of the gallery has what the widget needs and it reads data, the widget is drawn under
the form with those choices. It follows each change and saves nothing.

It is drawn by the two routes that already draw what is written and not saved (ADR 0329). The document
sent is the page's with only the new widget (`previewDocument`): it keeps the sources, the variables
and the connection to the filters, so the figures are those it will have once added, and the other
widgets run no query. The viewer draws it without header, variable bar or events (`bare`): a preview
changes neither the address nor the page.

## What it costs

Each change of the choices that changes what is asked runs a query. A title typed letter by letter
asks for one drawing once the typing stops.

## What is missing

Choosing among charts by seeing them: here one is chosen first, by its name. Drawing several at once
needs choosing their columns for each, and a layout for them.

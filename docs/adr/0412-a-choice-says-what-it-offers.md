# 0412. A choice of the page can say what it offers

Date: 2027-01-02. Status: accepted. It completes the variables of a page ([ADR 0195](0195-controls-events-and-navigation-with-context.md))
and the sets of a model ([ADR 0410](0410-a-model-knows-who-is-in-both-periods.md)).

## Context

A control that chooses a text took what it offers from the values of a column. That leaves out what is not in any
column: «everyone or only those who were in both periods» is a question about the page, and its answers are the sets
of a model. Nobody could build that control. The one that existed had to read a table made only to hold two words.

## Decision

- **A variable of type `choice` can have `choices`**: a value and, if it is read in another way, a label. Up to fifty.
- **What is not there is not taken**: neither as the value it starts with, nor from the address of the page, nor from a
  click. Without choices it goes on as before, and takes whatever its data bring.
- **A control over it needs no data.** If it had some, what the page says rules.
- **Nothing chosen is also an answer.** In a control of sets it is «everything», which is how it starts: adding it
  changes no figure.
- **In the editor a control offers the values of a column or the sets of a model**, and it is connected by itself
  with the widgets whose model has all of them. A widget that looked at one of those sets on its own leaves it to the
  control; another set that the control does not offer stays.

## Options that were left out

- A type of control only for sets. What is chosen and how it is drawn is the same, and there would be two.
- Writing the choices in the options of the control. The address of the page and its saved values are checked against
  the variable, and two controls over the same one could offer different things.

## Consequences

- It goes in version 9 of the page, which is not published yet. An earlier page says the same in it.
- The choices of a set keep the name it had when the control was added. If the model calls it something else later, the
  control goes on with the old one until somebody changes it.

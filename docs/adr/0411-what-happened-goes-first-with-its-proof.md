# 0411. What happened goes first, with its proof

Date: 2027-01-02. Status: accepted. It changes what the piece of ADR 0311 tells and how it is drawn. It
follows the way of working of ADR 0396: nothing that is seen is decided by the code alone.

## Context

«What happened» was a list of three lines about a goal. Without a goal it could not be used, it only knew
eight things to say, and each line had to be believed: nothing showed since when, compared with what, nor
what happened to the others. Most of them said what had been true for months, which is not news.

## Decision

- **What is least likely goes first, with the drawing that proves it.** A name, what happened in words, its
  figure and how much it changed. Beside it, all of its history, with the stretch since the last time
  something like it happened told apart, and the time before marked with its figure.
- **Something is told if it seldom happens to that one.** For each thing it is counted in which part of its
  own history it was also true. Over a quarter of the times it is its usual self, and it is not told. Whoever
  builds the page chooses how seldom. It is counted and never guessed, and nothing is written by a model.
- **A goal is no longer needed.** It asks for who, when and a figure. With a goal it also says who stopped
  meeting it and for how long, and a goal may be to be reached or not to be gone over.
- **Under it goes everybody else something happened to**, together with those of the same, with since when,
  the last figure and how much it changed. Those nothing happened to are named in one line: that nothing
  happened to them is also an answer.
- **The sentences go by what each time is.** Days, weeks, months, quarters or years, as the data comes or as
  whoever builds the page chooses: «3 weeks in a row» and «the highest in 16 months» come from it. What can
  not be added up is not put together, and the piece says so.
- **The last time is left out while it is not over**, and the piece says which one. Half a month would always
  be the lowest. It can be counted anyway.
- **It looks before the period chosen** (ADR 0457), and tells only what is of it: a page with a month chosen
  would otherwise have nothing to compare it with.
  If nothing came of what was chosen it says so, and if only a part came it shows its figure and compares it
  with nothing. Another month is never told in its place.
- **The total is asked of the source** (ADR 0403), and not added up here. If somebody is missing it says who,
  and it does not say how much the total changed.
- **With few dates nothing is called unusual.** It says so and lists them all with their figure.
- **Choosing one tells it, and the rest of the page looks at it.** A page that already looks at one tells
  that one.
- **Version 2 of the type.** One made before keeps its lines, about its goal, and its sentence, and nothing is
  added to it. What is new is turned on in its panel.
- **A slot that may be missing can start filled** (`proposed`). Without dates there is little to tell, but one
  made before without them has to remain valid, so they can not be required. The editor puts them from the
  start when there are any. It is the opposite of a goal, which is never put on its own.

## Options that were left out

- A card for each thing that happened. Ten cards of the same size say that the ten matter the same.
- Its own small curve in each row of the list. It is the same drawing many times, and too small to prove
  anything. Choosing a row draws it large.
- A threshold in percent, like «more than 10 %». What is a lot for one is every week for another.
- Words written by a model. They can not be checked, and the same data would say something else tomorrow.

## Consequences

- A list whose figures do not fit goes in fewer columns of names before it hides a figure that somebody
  turned on.
- On a page whose piece is narrow, what is told goes over the drawing and not beside it.
- The name of the measure is only seen on pointing and in the sentence. The title of the piece says it.
- Something that is true of all of them at once, like a holiday, is told of each one. The total goes first
  when it is the least likely.

# 0272. Data models read the saved copies

Phase and task: F5a · 7

Date: 2026-12-27. Status: proposed. First part of task 7 of F5a. It joins the model engine (ADR
[0237](0237-the-engine-that-computes-with-the-model.md) and 0246) with saved datasets (ADR
[0269](0269-saved-datasets.md)). The choices here were made by Claude with the recommended value; none is an
approval by the team.

## Context

The model contract (ADR 0225, point 5) says where it is computed: in the source if all the tables are of one same
connection, and on saved copies if not. The second half did not exist: the engine always went to the source, and a question
that joined two connections answered `needs_saved_copy` even if the datasets were saved.

What cannot happen: that an answer join figures from two moments, that the copy show someone a row that live
they would not see, or that saving a dataset leave without an answer a model that already answered.

## Decision

**1. Each dataset says in which places it can be read.** First the workspace's copies, if it has one that is valid (the rule
of ADR 0269, with no other apart), and then its connection. If its owner asked not to go to the source when the copy is missing, the
connection is never offered, not even to join it with a table that is live.

**2. A question is answered whole in a single place,** the first that all the tables it uses have. So:

- if all have a copy, it comes out of the copies, even if they are from different connections;
- if one lacks it, it comes out of the connection, as long as it is the same for all and none forbids it;
- if there is no place for all, it answers `needs_saved_copy` and names the first table of the question that has no
  copy: the one that has to be saved.

The tables that the question does not name but that are needed for the permission of the requester, the exchange
rates and the calendar also count. Those that are not used change nothing.

**3. If the chosen place does not serve, it starts again.** The engine looks at the tables before the first statement. If even
so one that is not there shows up, it throws away what was computed and answers again in the places left. Each round has
fewer places than the previous one, so it ends.

**4. If a refresh changes a copy halfway through a question, the whole question is repeated** with the copies of that
moment. If the copy is missing and nobody put another, it is not tried again with it: it comes out of the source, or it is said that it is missing.

**5. Reading copies goes through the same door** (`runQuery`) with a destination of its own, which carries which copies it reads:

- the row and column policy goes inside the statement, the same as in the source, and is decided with today's rules;
- it takes no connection slot and does not ask to confirm a large read, because it does not touch them;
- the limits of the connections the copies came from hold: of each limit, the lowest;
- a connection that is being removed is not read through its copy either;
- an agent receives the answer only if each source connection allows it (ADR 0271), and it is looked at before opening
  any copy. The sensitive columns arrive empty for it;
- the history names the connection if it is only one. If there are several, it is left empty, and its figures are not shown to another
  person: there is no connection to say whether they can see them;
- with a policy involved, the error message of the store goes only to whoever sees everything there is in all those connections.

**6. The answer says from when the oldest copy it read is and whether any is stale,** also that of the calendar
of a comparison rule. The page marks the widget as stale, the same as with a dataset. If copies are missing, it says so
with a text of its own. The route that receives the question delivers it in `saved`, next to the engine's answer, which does not
change.

**7. The "Guardado" tab says it where one chooses.** Saving a dataset does not ensure that a model always reads it from its
copy: if it joins it with another that does not have one, it may read both from the source. The option "Si no hay una copia que valga"
decides that case too, and the screen tells it in the mode and in the option.

## Where it lives

- `packages/query/src/model/engine-context.ts` chooses the place; `engine.ts` starts again.
- `apps/web/src/server/model-query.ts` builds the places of each dataset and repeats the question.
- `apps/web/src/server/query-run.ts` (`runOnCopies`) runs the statement. The engine still executes in a
  single place (`execute`): there it is said who applies the policy, the engine or the statement itself.
- The model's contract does not change, nor does that of the answer. There is no migration.

## Assumptions, and what happens if they fail

- **The copies of a workspace are in the same store and one role reads them all** (ADR 0269). If one is not there, the
  whole statement fails and point 4 applies.
- **The store computes the same as the source.** It is tested with Postgres on both sides. With another source, the copy brings
  the values its connector delivered and the calculation is always done in the store: the result may differ in the
  cases that ADR 0269 already accepts.

## Limits that are accepted

- **The copies of a question can be from different times.** Each dataset is refreshed apart. Refreshing them together and in
  order belongs to task 4 of F4.
- **A question that is repeated leaves in the history the statements of both rounds:** both were executed.
- **A dataset with parameters cannot be saved** (ADR 0269), so a model that uses them stays in the source.

## What follows

- That the model choose a summary table by itself, the rest of task 7, goes after task 4 of F4.
- The chained datasets of that task stay out of the models until how those without a
  connection are read is adjusted.

## Alternatives

- **Reading each table where it is and joining in the app.** It brings loose rows to the app, which ADR 0225 forbids.
- **Copying on the spot whatever is missing.** A question of one page would come to read a whole table of the source without
  anyone asking.
- **Each statement choosing its place.** An answer could add up today's sales and yesterday's budgets without saying so.
- **Failing if a table in saved mode lacks the copy.** Saving a dataset would break models that already answered, and
  there is already a setting for whoever wants that.

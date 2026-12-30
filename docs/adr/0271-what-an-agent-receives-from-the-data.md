# 0271. What an agent receives from the data

Phase and task: F2b · 6

Date: 27-Dec-2026. Status: in force. Task 6 of F2b. Touches sensitive paths (`packages/db/src/schema.ts`,
`server/query-run.ts`, `server/data-access.ts`, `server/connections.ts`, `server/agent-door/`,
`server/agent-tools/`) and adds to the list `server/agent-data.ts` and `packages/core/src/agent-output`.
It adds a migration. What is marked as a proposal was not asked for by the plan.

## Context

What a tool returns travels to the provider of the person's agent. The plan asks for three
tools (querying a dataset, its profile and the data of a widget), an output level per
connection and that sensitive columns not go out. The tool contract (ADR 0258) already sets up to
200 rows per call, the provenance and the caps.

## Decision

**1. The level is chosen by whoever administers the connection, on its screen.** There are three: "Filas", "Solo
cifras resumidas" and "Ningún dato". It is saved in `connection.agent_output`. Empty means "whatever
the installation says", and follows `AGENT_DATA_OUTPUT_DEFAULT` if that changes. The installation starts at
"Filas", as the plan answered (question 2). The change asks for `connection.manage`, holds from the next
call and stays in the audit with its before and its after.

**2. The engine applies it, not each tool.** `runQuery` with `origin: "agent"` looks at the level in the
connection that that same execution resolved, before reading the cache and before reaching the source. The
caller says what it is going to deliver (`agentAnswer`), and without saying it, it counts as rows. A tool that
forgets is left at the most closed. A set of services without an installation level counts as "Ningún dato".

**3. A sensitive column always arrives empty to an agent**, also if the person sees it in the app.
There is no permission that changes it. It is decided where access is decided (`data-access.ts`, with
`reader: "agent"`), so the cache fingerprint is already another: what the person left saved is of no
use to their agent. Grouping or ordering by it sees empty values, and filtering by it is rejected
(`field_masked`). It holds the same for the data model.
It also holds on reading the saved copy of a dataset (ADR 0269): the copy keeps the whole rows and the
two rules are applied on reading it, so changing the level does not ask to save again. The tools say
from when the copy is and whether it is stale.
A loose query or a draft do not run for an agent on a connection with protected columns: there
the engine does not know which column is which.

**4. With "Solo cifras resumidas", whoever administers chooses what counts as summarized.** They are two more
options on the same screen, which the review asked not to leave fixed:

- **Minimum rows behind each figure** (`connection.agent_min_rows`). It starts at 2. With 1, the figure
  of a single row also comes out.
- **Smallest and largest of a column** (`connection.agent_extremes`): none, only of numbers, dates and
  times, or of any column. It starts at the second. It goes apart because the minimum of rows does not
  protect them: they are the exact value of a row even if the group has thousands.

`agent-data.ts`, through which the tools that summarize go, counts how many rows there are behind each
figure. A group with fewer than the minimum is not delivered, and it is said how many are missing; a figure whose column
has fewer values than the minimum goes null. The caller tells the engine with which rule it built the
answer, and if the connection now asks for a stricter one, the query does not run.

**An answer does not change with what it did not deliver.** The minimum is part of the shape that is asked for
(`ShapeMinimum`), and is applied as soon as the measures are there, before ordering and cutting:

- A group that does not come out takes no place in the order or under the limit: the first ten are the first
  ten of those that do come out. A null figure goes at the end, like every null; without a requested order, also
  (without a requested order, since ADR 0282, the groups go by their keys).
- The rest row is not delivered if it would join a missing group (`restWithheld`), and its figure goes null
  if some group is missing that one.
- Each operation of a calculated field declares which groups it comes out of: its own, the previous ones or all. If
  it mixes groups and one is missing, it is rejected, also if it would be left under the limit. A new operation does not
  compile until it declares it.

When the source cuts (ADR 0226), the minimum goes in the same query that orders and cuts, and another counts
what is missing. The tests compare workspaces that are equal except for the value that is not delivered, smaller, in
between and larger than the others: no answer tells them apart, whoever computes. In MySQL and MariaDB
it is compared with the engine, also with random shapes.

**5. Three tools.** `query_dataset` delivers rows of a published dataset, without ordering or
filtering. `profile_dataset` describes its columns over all the rows: empty values, distinct ones, range and
most repeated values. `preview_widget_data` computes what a widget of a page that the
agent sends whole would receive, without saving it, along the same path as the app; the totals and the
groups come out through there. They ask for `query.edit`, and the last one also `page.edit`: they are the permissions the app asks for the
same. `get_dataset` says beforehand what an agent receives from that dataset.

**6. Errors carry no data.** The agent receives the reason and what to do; the text the
source sent, never, because it may repeat a value.

## What is assumed, and what happens if it fails

- **Deduction between answers is not avoided.** The total of everything minus the total of everything except one row
  is that row, and each question on its own joins many. Narrowing a filter little by little reaches the same.
  Raising the minimum does not close it. Closing it asks to remember what was answered to each agent, or to add
  noise to the figures: the first does not withstand two keys, and the second delivers false numbers. That is why the
  screen says it where the level is chosen, and a test leaves it in view. Whoever does not accept it chooses
  "Ningún dato".
- **With the smallest, the largest and the total of a group of three rows the three are known.** It is avoided with
  "No los recibe" or with a higher minimum.
- **If all the rows of a group have the same value, its average is the value of each one.** The minimum
  counts rows, not distinct values.
- **The count of what is missing is said**: how many groups did not come out and how many rows a group with
  a null figure has. That does not say what their values are.
- **Without a requested order, the groups come out as the dataset query delivers them.** If whoever wrote it
  ordered by a value, the order of the groups that do come out is visible.
  > **Note (ADR 0282).** No longer in force: without a requested order, the groups go by their keys.
- **A dataset parameter can filter by a sensitive column**, if whoever wrote the query put it
  there. It is so also in the app for whoever does not see it.
- **A column that nobody marked as sensitive goes out.** It is marked in the "Acceso" tab of the dataset page
  (ADR 0273).

## What is left out

The widgets bound to a data model and the comparisons are not previewed yet. An
answer of a model counts as rows, because it does not go through the rule of the groups of one row.

## Alternatives ruled out

- **A permission for the agent to see the sensitive data.** The plan asks that it not go out, and a permission inherited
  from the person would open it without anyone choosing it.
- **Applying it in each tool.** One that forgets is a leak.
- **A new connection closed by default.** The plan answered "Filas". The installation that wants the
  opposite sets it once.

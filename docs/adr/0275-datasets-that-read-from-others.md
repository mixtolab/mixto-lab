# 0275. Datasets that read from other saved datasets

Phase and task: F4 · 4

Date: 2026-12-27. Status: proposed. Task 4 of F4. Follows ADR [0269](0269-saved-datasets.md) and the
data access of ADR [0032](0032-data-access-contract.md). What is marked **proposal** the team did not ask for.

## Context

Task 3 left copies of datasets in the store. Now a dataset can be built on them, also crossing
different connections. What cannot happen: that this way someone sees rows or columns they would not see in each source,
that someone reaches a copy that is not theirs, that the chain bites its own tail, or that a figure built with
stale data looks up to date.

## Decision

**1. A dataset without a connection reads from others.** It is created with "Datos guardados de otros datasets". Its definition
(version 5) names each source with the table name with which it is written in the query:
`references: [{ name, datasetId }]`. Each source has to be published and in saved mode. The query is
written in the store's SQL and is wrapped: `with "ventas" as (select <columns> from <copy>), … (query)`.

**2. Access closed by default, decided on each read.** Only whoever sees all its sources whole, direct and
indirect, sees the chained dataset: all the rows and no empty column. It is checked on reading, on
testing, on refreshing, on publishing and on changing the mode, not only on refreshing: if later an access is removed or
a sensitive column is marked, it stops delivering it from the next query, even if the copy is old. The
warning does not name the sources. The chained dataset's own policy applies besides on its result.

The hidden column of a source is not read: it does not enter the query or the permissions it runs with. Hiding a
column leaves old the copy of whoever used it.

**3. The database enforces it.** Each chained dataset runs with its own read-only
credential, with `SELECT` permission only on the named columns of the copies it uses. A query that
names another table or another column is rejected by the database, not by the app. The cleanup removes the credentials of deleted
datasets and those that no longer read anything.

**4. A stale copy is inherited.** The chained copy notes which copies it came out of
(`dataset_copy.inputs`, migration 0049). If any of them passed its deadline, the one that came out of it is stale;
if there is a newer one of a source, the copy says so. Its "read at" is the oldest of those it used.

**Removing a copy does not wait for whoever is reading it.** Refreshing a chained one reads the copy of its source and, with that
read open, asks for the lock of the workspace's copies to put its own. The refresh of the source removes the
previous copy with that same lock: if it waited for the readers, the two were stuck until the deadline, and
the database did not see it. Now the store takes the table without waiting (`nowait`); if it is being read, it changes nothing
and the cleanup removes it later.

**The fingerprint of a copy comes from what that copy read.** On refreshing a chained one, of each source are noted the
saved fingerprint of the copy that was chosen and the hidden columns that were left out, in the same step in which they are
chosen. Before, it was found out afterwards: if in between someone hid a column or published another version of the source,
the copy came out with the old and noted the new, so it passed as up to date. On putting the copy it is compared with
today's fingerprint, with the locks taken; if something changed, the refresh fails with its reason and the previous
copy stays. It does not depend on deadlines or on two things not happening at once.

**Each dataset of the chain is found out once per traversal.** Today's fingerprint walked every path: in a
layered chain, twice the queries per layer. Now what was already found out is remembered while that traversal lasts, and
the cost grows with the number of datasets. It is not kept between requests: each read looks again at how
everything is today.

**5. No cycles.** Saving a version and publishing walk the dependency map; a cycle is rejected with the
path by its names. Publishing what reads from others takes the workspace lock, so that two publications at
once do not close between them a cycle that neither sees.

Changing how a chained one is saved or refreshing it also asks to see it whole, as publishing or deleting it does.

The table name of a source takes the letters of any language ("año" is valid), without capitals, up to the 63
bytes the database admits.

**6. Refreshing the chain.** In the "Guardado" tab one chooses what to refresh: only this one, this one and what it needs,
or also what depends on it (the initial value, **proposal**). The screen asks for each one through its route, sources
first, with its permissions, limits and warnings; a failure stops only those that depend on the one that failed. The order and
what is skipped come from `core/dataset-graph.ts`, tested with random maps. The scheduled refresh of task
1 will use the same functions.

**7. "Resumen de" (proposal of the plan).** Any dataset can declare which dataset it summarizes, by which columns it
groups (a date, besides, how it was cut: hour, day, week, month, quarter or year, with its zone, the day the
week starts and the month the year starts) and which count each one carries: sum, minimum, maximum or count. The
average is not saved: sum and count are saved. Publishing checks that the detail columns exist and are
of the type that was declared. Here it is only declared; F5a task 7 uses it.

**8. For an agent, the sources are looked at as the agent sees them.** For an agent a sensitive column arrives empty
(ADR 0271), so a source with a sensitive column it does not see whole: the chained one is closed for it
even if the person does see it. The hidden column is not read for anyone. The chained one's own policy holds
also for the agent.

The output level comes from the connections it comes from, direct and indirect, **as they are today** and not as
they were when the copy was made: **the strictest** of all holds. If one gives it nothing, neither does the chained one; if the
most closed one gives "Solo cifras resumidas", the minimum of rows is the highest among those that ask for it and the smallest and the
largest, the least that any gives. If some source cannot be determined (deleted, unpublished or with its connection
being removed), nothing is delivered. A chained one has no level of its own.

The minimum counts the rows of the chained one, just as in a dataset of one connection it counts those of its query.
A query that first joins or repeats rows changes how many of the source are behind each one; whoever
writes it sees the sources whole. Counting the rows of the source behind each figure stays as a **proposal**.

**9. The "Acceso" tab holds the same.** The columns of a chained one are marked like those of any (ADR
0273). Since it has no connection, the tab brings `connection: null` and does not offer the "first protection" or the list
of open datasets of a connection.

## What is left out

- **Rows trimmed per person (pending proposal).** Today whoever sees only a part of a source sees nothing of the
  chained one. Filtering on each read the rows of each source before crossing them is possible, but changes the
  result of the calculations depending on who looks; it is left to be decided apart.
- **Long queries, estimation and result cache** do not apply to a chained dataset.
- **Data models** do not admit it yet. They already read the copies of the datasets with a connection (ADR 0272); what is missing is
  adjusting how they read those of one that does not have it (F5a task 7), and the "Guardado" tab of a chained one says so.
- **Access on declaring a summary.** Publishing compares "Resumen de" with the published columns of the detail,
  also the hidden ones, without looking at whether whoever publishes sees them: the rejection lets one know whether one exists and its type. Today
  it is only declared; F5a task 7 decides with what access one answers with a summary.
- **Turning off the saved mode of a source** that others read does not warn (deleting it does ask); they are left without data, with
  their reason.

## Assumptions

- **The copy tables have the columns their record says.** If the store does not have them, the
  query fails; it does not deliver more than it should.
- **A policy that does not fit its result closes access** also this way. With a source published without
  measured columns, it is checked against those of its copy on reading.

## Alternatives

- **A role that reads all the copies of the workspace.** It is that of task 3; one badly built query would be enough to read
  someone else's copy.
- **Keeping the list of copy numbers in the fingerprint.** It would leave the copy old at each refresh of the source, and with
  "no mostrar datos hasta refrescar" it would switch it off without anything having changed.
- **A single request that refreshes the whole chain on the server.** It lengthens a request without limit and duplicates the
  permissions and warnings that the refresh of each one already has.

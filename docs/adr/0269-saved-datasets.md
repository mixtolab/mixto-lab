# 0269. Saved datasets: a copy that changes all at once

Phase and task: F4 · 3

Date: 2026-12-27. Status: proposed. Task 3 of F4. It uses the store of ADR
[0033](0033-materialization-store.md) and 0064, the engine of ADR 0031 and the data access of ADR 0032.
What is marked **proposal** the team did not ask for: it is a choice of this task.

## Context

Up to here a dataset is a query that goes to the source, with cache. The plan asks for a second way: saving its
result in the own store and reading the copy. It asks three things of that copy: that it change all at once, that it have
limits and that it declare how often it should be up to date. What cannot happen: that a half-done refresh be seen, or that
the copy show someone a row that live they would not see.

## Decision

**1. Two modes, chosen in the dataset editor.** Live, as always, or saved. Only the published version is
saved. The pages do not notice: they ask for the dataset the same as before. The refresh is by hand; the scheduled one arrives with
task 1 of F4.

**2. Each refresh writes a new table and puts it in place in a single transaction.** In that transaction the table comes into
view, the copy is noted, which one is the dataset's is changed and the previous one is retired. If something fails before (the source, a
limit, the store, the process), nothing changed: the previous one is still read and the tab says why it failed.

**3. A copy is valid only if it came out of the same thing that would run today.** A fingerprint of the published version, the
state of the connection and the workspace variables the query uses is compared. It is the rule of ADR 0225. Publishing another version
or saving the connection (also if only the key changed) leaves the copy out without anyone having to remember.

**4. Without a valid copy, whoever edits the dataset decides** (**proposal**): go to the source (initial value) or show no
data until a refresh, for a source that cannot receive the queries of the pages. In that case the page says that
a refresh is missing.

**5. The copy is read through the same door as everything else** (`runQuery`). Access is decided with today's policies
of the source connection, not with those of the day it was copied, and rows and columns are filtered the same. The copy keeps
all the rows, that is why refreshing asks to be able to edit the dataset and see the whole connection. (Changed by
[ADR 0315](0315-a-saved-copy-calculates-the-shapes.md): the shapes of a page open the copy once for all of them, with that same access.)

Choosing the mode asks the same, like publishing or deleting (ADR 0032): it changes what everyone receives. Without that rule, whoever sees
only a part could turn a dataset back to live, lose the copy and not be able to redo it. Claude decided it with the recommended
value; it is not an approval by the team.

Whoever does not receive all the rows of a dataset is not told how many the copy has or how much it takes, nor how much
the workspace uses if any of its copies is in that case. They are told that it is not shown. It is the rule of the history
(ADR 0090). The audit notes which version was copied, without those numbers.

**6. What changes per person cannot be saved.** A query with parameters or with variables of whoever looks does not
enter saved mode, and the editor names which ones prevent it. If one like that is published afterwards, the publication is not
blocked: the copy stops being valid and point 4 applies.

**7. One refresh at a time per dataset.** Whoever refreshes takes a turn that expires by itself, with the database clock. The turn
is checked again inside the transaction of point 2: one that fell behind and lost the turn ends in
`refresh_superseded` and does not step on the one that followed. The deadline decides when another can be started, never which copy stays.

In that same transaction the fingerprint of point 3 is built again, with the workspace, the connection and the dataset held so
that they do not change. If it is no longer the one that was copied, the refresh ends in `refresh_outdated` and the previous copy stays: it can
become valid again, for example if its version was published again.

**8. Limits.** Rows and size per dataset, and size per workspace. The installation puts the ceiling (`SAVED_DATASET_MAX_ROWS`,
`SAVED_DATASET_MAX_MB`, `SAVED_DATASETS_WORKSPACE_MAX_MB`) and each dataset can ask for less. The size is the one the database
measures. Going over makes the refresh fail: a part is never saved. That of the workspace is decided on putting the copy, with the
store lock, so that two refreshes together do not go over it.

The code puts no other cap: the database only requires numbers from 1.

**9. Expected freshness.** Each dataset can declare it, as long as wanted. Past that time the copy is still read, and the editor and the
page mark it as stale. Empty, it does not warn: there is no factory deadline. The alerts of task 9 will read this piece of data.

**10. Cleanup.** The retired copy is deleted when the refresh ends. If someone is reading it, a task that
runs every five minutes removes it, which also deletes those of removed datasets. It takes them at random, so that some that cannot
be deleted do not leave the others without a turn.

## Where it lives

- `dataset_saved` (what was chosen, the turn and the last failure) and `dataset_copy` (each copy), migration 0047.
- `apps/web/src/server/saved-datasets.ts` chooses and refreshes; `saved-copy.ts` says whether a copy is valid; the engine reads.
- All the copies of a workspace share a schema and a read-only role in the store, so that task 4 can join
  some with others.
- `packages/query/src/stream.ts` reads a result in batches, without holding it whole in memory.
- `apps/web/src/server/saved-*.ts` enters the list of sensitive paths (**proposal**): it decides what data is served.

## Limits that are accepted

- **What is saved is not identical letter by letter in two cases.** A JSON value loses the order of its keys, and a
  time with more than six decimals of a second is rounded. The rest of the types give the same, tested with odd values.
- **A column with a repeated or empty name, or of more than 63 bytes, is not saved:** the refresh fails and says so.
- **If the query uses the current time, the copy has the time at which it was read.** That is what saving means.
- **On refreshing, the new copy and the previous one take disk space at once.** It is warned in the installation guide.
- **Copying does not obey the connection's cap of rows per query,** which is for screens: it obeys those of point 8. The
  cap of data read from the source does hold, and so does the warning before a large read.
- **Closing the page cuts the refresh** and leaves the previous copy, as in ADR 0091. In a serverless setup the
  platform's deadline cuts it too.
- **The cap per workspace is one for the whole installation.** Choosing a different one per workspace belongs to the caps of F4.
- **The history says which run was a refresh,** but not which ones read the copy and which the source.
- **Deleting a workspace would leave its copies in the store.** Today the app does not delete workspaces.

## What follows

- **Task 4:** the read role sees all the copies of the workspace. The task has to build the references between
  datasets itself and check the access of each one; the role does not protect it from a reference to someone else's copy.
- **Data models** read the copies since ADR [0272](0272-models-read-the-saved-copies.md).
- **Task 9:** warning about a stale copy and marking it on the page have to be two separate choices. Today the deadline
  only marks it.

## Alternatives

- **Emptying and filling the same table in a transaction.** A large table would hold the lock of all those who read
  while it is being copied.
- **Marking the copy as expired on publishing or on editing the connection.** It depends on each path remembering to mark.
- **One copy per person.** It repeats the same data and stops being valid on changing a policy.
- **Saving in the result cache.** It can throw out an entry at any moment and it stores whole results, not millions of rows.

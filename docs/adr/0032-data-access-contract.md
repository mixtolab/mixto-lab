# 0032. Data access contract: user attributes, row policies and column classes

Phase and task: F1 · 25

Date: 2026-11-18. Status: approved by the team on 18-Nov-2026, after the cold review (see "Changes from
the review", at the end). Proposed by the builder (a one-time contract). Task 25 of F1. Anything marked
as a proposal was not requested.

The request: user attributes, row policy and a minimal column class (normal, sensitive, hidden), applied
in the query engine. It is done when a query by someone without permission over a row or a column does
not return it by any path (model query, free SQL, cache, export), with a test battery of two people and
three policies, and when everything behaves as today if there is no policy.

## Decision

### The three pieces

- **User attribute.** A named datum of the space (`region`, `sucursales`), of type `text` or `number`. A
  value is assigned to a person or a group: a list of values, or the "all" wildcard. What applies to a
  person is their own plus their groups'.
- **Row policy.** On a dataset: "this column of the result has to be among the values of this
  attribute". A dataset can have several; a row has to satisfy all of them.
- **Column class.** Each column of a dataset's result is normal, sensitive or hidden.
  - Normal: received by anyone who can read the dataset.
  - Sensitive: its value arrives only for people with the `sensitive_data.view` permission. For the
    others the column arrives empty, marked `masked` so that nobody mistakes that emptiness for data.
  - Hidden: it reaches nobody who reads the dataset. It is for a column the query needs (for example,
    the one a row policy looks at) and that nobody should see.

### Rules that do not change

1. **Closed by default.** Someone with no value for an attribute a policy uses receives no rows. Seeing
   everything requires the wildcard, granted on purpose. A row with an empty column passes no filter.
2. **Without a policy, as today.** A dataset without a policy, and a connection with no datasets that
   have one, behave exactly as before this contract, including their fingerprint.
3. **A single door.** The policy is applied by the engine (`executeQuery` in `@mixto/query`), not by
   each surface. What the engine returns is already filtered: there is no intermediate result with extra
   rows or values.
4. **No exceptions by role.** Space administrators also need the wildcard to see all rows.
5. **The policy belongs to the dataset, not to its versions.** Publishing another version or going back
   to an earlier one does not remove it.
6. **If the policy does not match the result, nothing is delivered to anyone.** If a column the policy
   names is missing, or a row policy's column has a type that cannot be compared with its attribute, the
   execution fails (`access_policy_not_applicable`). A column renamed in a new version is not silently
   left unprotected.

### How the engine applies it

`decideAccess(política, persona)` in `@mixto/core` returns the decision: which rows (all, none, or those
matching some filters), which columns arrive empty and which do not arrive at all. Without a policy it
returns `null`. `executeQuery` receives that decision and passes each row through the door (`access.ts`)
as soon as it reads it, before counting rows and size. As a result:

- Limits count what the person receives. A result does not come out "truncated" because of rows they do
  not see, and the history records the rows they received.
- Someone who receives no rows reads none: they still get the columns.
- With a row filter, no row cap is passed to the connector (that cap would count before filtering). Time
  and bytes read still apply.

The comparison is done by the engine, not the source: text is compared exactly (case and spaces count);
a number, by its value (`12`, `12.0` and `012` are the same), against columns of type integer or
decimal. Other types are not compared. Columns are looked up by their exact name; if the result has two
with the same name, the rule applies to both.

The query text is not touched and nothing depends on the dialect, so this holds for any source, today's
or future ones.

### The paths

| Path                                                          | What happens                                                                       |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Published version of a dataset                                | Runs with the requester's decision                                                 |
| Free SQL: ad hoc query or draft                               | Only runs for someone with full access to the connection                           |
| Publishing, changing the connection of, or deleting a dataset | Requires full access to the connection (to both, if it is moved)                   |
| Choosing whether a dataset is saved, and refreshing it        | Requires full access to the connection (F4 task 3, ADR 0269)                       |
| Cache (task 10)                                               | The decision goes into the key; only already filtered results are saved. See below |
| Model, export, pages, deliveries, agent                       | Do not exist yet. They will go through `runQuery`; their rules are at the end      |

**Full access to a connection.** The engine cannot filter a text it does not know: writing SQL against a
connection means reading whatever its credential can read. So free SQL is denied (`forbidden`, reason
`data_access_restricted`) to anyone who does not see everything: they need the wildcard on every
attribute used by the policies of that connection's datasets and, if any has sensitive or hidden
columns, the `sensitive_data.view` permission. Publishing requires the same, because otherwise a person
with limited scope could publish another query on the same connection, without a policy, and read
through it. So do deleting and moving, because they take the policy with them. Saving a draft or an
unpublished version exposes nothing and does not require it. Every rejected attempt to run free SQL
stays in the history. For someone who does have full access, free SQL runs as is, unfiltered: including
the draft of a dataset that has a policy.

**The source's message.** It can repeat a value from someone else's row (for example, when a conversion
fails). In a dataset with a policy it reaches the response only for people with full access; the others
get the error class. The same goes for the column names of a policy that does not match. And when a
policy is involved (that of the dataset being run or, in free SQL, any on its connection) that message
is not saved: the history and the log keep the error class and the connector's fixed message, and an
internal failure keeps its name and stack trace, without its text. Nor does the error the engine hands
its caller carry it inside, not even as a cause: the route logs in full anything that is not an app
error, and it would have ended up written that way. Someone who sees the whole connection reads it in
the response by running again. Without a policy it is saved and logged in full, as before.

**An unstated decision does not run.** `executeQuery` always asks for the decision: without a policy it
is passed `null`. Forgetting it does not compile and, if it still arrives without one, the engine asks
the source for nothing. Nor does the door trust the decision it receives: every column it uses (to
filter, empty or remove) has to be in the result, whether or not the decision lists it as required.

### The cache key

`accessKey(decisión)` in `@mixto/core` gives the part of the key that depends on who is looking: the
whole decision in a stable form. It includes the filters with their values, the empty columns, the ones
that do not arrive and what the policy requires of the result (its columns and the types they are
compared with). It is by scope, not by person: two people who would receive the same thing share; one
with the wildcard and another with the complete list do not. `queryFingerprint` (in
`server/query-run.ts`) already includes it in the fingerprint that goes to the history. Without a policy
it adds nothing.

For task 10, three rules:

1. The key always carries that whole fingerprint, plus the dataset and its version. The cache may add
   whatever it needs (the limits the requester asked for, the connection), but it removes nothing and
   does not rebuild the access part on its own.
2. Only what `executeQuery` returns under that same decision is saved. Never raw rows to be filtered
   later.
3. The decision is taken on every request, before looking in the cache; and free SQL goes through
   `assertFullConnectionAccess`, also before looking. A change of policy or values changes the key on
   the next request; no invalidation is needed for correctness.

### What is saved (migration 0012)

`user_attribute` (key and type), `user_attribute_value` (a value or the wildcard, for a person or a
group), `dataset_row_policy` (dataset, column, attribute, operator `in`) and `dataset_column_class`
(dataset, column, `sensitive` or `hidden`). The database requires the person to be a member and
everything to belong to the same space; values are deleted with the person, the group or the attribute;
an attribute used by a policy cannot be deleted. These are tables, not documents: they have no schema
version. They are four tables more than the plan counted for F1.

The facts behind each decision are read with a single query, so the policy and the values come from the
same snapshot of the database.

### Permissions and audit

Two new permissions in the catalog, for owner and administrator (proposal): `data_access.manage` (define
attributes, values and policies) and `sensitive_data.view`. The matrix goes from 44 to 52 cells.

ADR 0006 says rows and columns "do not go through `can`". That is still so: which rows and columns
someone receives is decided and applied by the engine. What is a separate permission, like any other, is
who can see a sensitive column and who manages access.

Every change is recorded in the audit with its before and after: `data_access.attribute_created`,
`attribute_deleted`, `grant_set` and `policy_set`.

## Proposals (not requested)

- **Who sees a sensitive column:** a separate permission of the role. The plan did not specify it for
  F1; F4 refines it with masks by role or group.
- **What someone who does not see it receives:** the column empty and marked, not a missing column, so
  the result has the same shape for everyone.
- **Hidden applies to all readers**, administrators included. It is only seen with free SQL, which
  requires full access.
- **Full access is derived**, not configured: it comes from the policies and the values.
- **Publishing, moving and deleting require full access.**
- **The wildcard is granted by whoever manages access, even to themselves.** `data_access.manage` is the
  permission to decide who sees what, so it does not clash with "nobody grants a permission they do not
  have". A connection's first policy takes free SQL away from everyone, including whoever set it, until
  someone has the wildcard.
- **The policy lives outside the version**, and so do the classes. F4's reasoning says the class goes
  "next to the result schema"; if it traveled inside the version, going back to an old version would
  lose it.
- **Failing closed** when the policy does not match the result.
- **Two attribute types** (`text`, `number`) and a single operator (`in`).
- **Filtering in the engine, not in the query.** Wrapping the SQL depends on the dialect (a `;` at the
  end, an unclosed comment, an `order by` inside a subquery) and the connector contract does not declare
  it. It remains a possible speed improvement, never the guarantee.

## What this contract does not cover

- **It protects against readers, not against writers.** Someone with full access decides what a query
  delivers: they can rename a column or publish a dataset without a policy.
- **A dataset without a policy on a protected connection stays open** to anyone who can read it. F4
  shows it in its access review.
- **Two connections to the same database** are protected separately. Someone who can create connections
  and knows the database password can read through a new connection; today those are the same people who
  manage access. With F4's custom roles they no longer are: see "F4, task 16".
- **A parameter that filters by a sensitive or hidden column lets its value be guessed**, and a query
  that sorts by it lets its order be seen. Preventing that requires reading the SQL: it goes with F4's
  masks (task 18).
- **The query text and the names of its columns** are visible to query editors, including those of a
  hidden column. The values are not.
- **A policy that changes while a query is running** applies from the next query: the one already in
  flight finishes with the decision it started with, for at most the time limit.
- **Publishing right as someone sets a connection's first policy** leaves that dataset published and
  without a policy, just as if it had been published a moment earlier. It is the same case as the
  dataset without a policy above.

## What it costs

- Rows the person does not receive are still read from the source. A large dataset of which someone sees
  little takes longer, and may be cut off by the time limit. The query's author can narrow it with
  context variables; the policy is still the guarantee.
- To know that a result is not truncated you have to read to the end.
- Each execution runs one more query against the configuration database.
- Text is compared exactly: `Norte` and `norte` are different values.

## For the tasks that follow

- **10 (cache).** The three rules of "The cache key". Prewarming is per access key, with a person as
  actor. Today's fingerprint does not include the limits the requester asked for: a result cut to fewer
  rows is no good to someone who asks for more, so the cache adds them to its key or does not save
  truncated results.
- **11 (queue and cancellation).** A queued job runs `runQuery` with the person as actor, read again
  when it runs. Its result belongs to that access key: whoever collects it goes through the same
  decision.
- **7 (catalog).** Table and column names are not data. A sample of rows is free SQL: it requires
  `assertFullConnectionAccess`. When a session is opened to read the catalog, the
  `connection-boundary.test.ts` test will fail on purpose: add the catalog module to its list of modules
  that open sessions.
- **14 (result schema).** The schema is measured by whoever writes, with full access, and includes the
  hidden columns: what is offered for building a page does not include them. The schema change warning
  names the policy column that disappeared.
- **15 to 18, 22 and 23 (other sources).** The door does not depend on the source. Loading or refreshing
  data is writing: it requires full access to its connection. With a row filter the engine asks the
  connector for the highest row cap there is (`Number.MAX_SAFE_INTEGER`): a connector whose source does
  not accept such a cap trims it itself and keeps delivering in batches.
- **19 (history).** For a query with a policy involved, the history does not have the source's message:
  it has the error class and the connector's fixed message, which can be shown to anyone who sees the
  history. For a query without a policy it has it in full, and showing it is still only for query
  editors. `bytes_read` refers to everything read, not to what was delivered.
- **24 (load).** Measure with policies too: filtering has a cost in the engine.
- **F2 (pages).** Each reader runs as themselves, never as whoever built the page. The widget shows
  `masked` as "protected", not as empty, as the editor grid already does.
- **F3 and F5 (exploration, model).** A model query only computes over already filtered rows: either it
  aggregates inside the engine, or it pushes the filter down to the source with a way of wrapping that
  the dialect declares safe (that changes ADR 0022, so the team decides). It does not filter, sort or
  group by a column that is empty or hidden for that person. Until that is decided, a query that groups
  over a dataset with a policy and does not return the policy column delivers nothing: it fails closed,
  not open. This contract does not change with that decision: the access decision and its key stay the
  same, and another way of applying them is added.
- **F4, task 17.** Routes and screens on `server/data-access.ts`, "view as", and a warning before saving
  a connection's first policy, listing that connection's datasets that are already published without a
  policy, because they stay open. `{{user.attr.<clave>}}` is reserved for using an attribute inside a
  query; what the wildcard writes remains to be decided.
- **F4, task 16 (people, groups and custom roles).** Adding someone to a group that has attribute values
  grants them data access. Changing the members of such a group requires `data_access.manage`, or
  whatever F4 decides instead. Today nothing in the app changes a group's members. And a custom role
  that can create connections without being able to manage access gets around the policies with a new
  connection to the same database: either those two permissions go together, or creating a connection to
  a destination that already has policies requires `data_access.manage`.
- **F4, task 18.** Partial masks add forms to the per-column decision. The export permission is separate
  and is checked before `runQuery`.
- **F4 (deliveries and alerts).** One execution per recipient, with that recipient as actor.
- **F5a (agent).** The agent writes free SQL only for people with full access. For the others it queries
  published datasets.
- **F6b (links and keys).** These are other forms of actor: without attributes, they receive no rows.

## How it is tested

- `packages/core/src/data-access.test.ts` (25): attributes, the decision, the comparison, the key (same
  scope, same key; different scope, different key; the wildcard is not the list; different policy,
  different key) and full access. The permissions matrix, with its 52 cells.
- `packages/query/src/access.test.ts` (22): the door inside `executeQuery`, with hand-made sessions:
  what is read, what the connector is asked for, the limits and each rejection, including that of a
  malformed or unstated decision.
- `apps/web/src/server/data-access.test.ts` (45), with the real database: two people by three policies
  with the matrix written by hand, the classes, free SQL, the workarounds (publishing another dataset,
  deleting, moving, going back to a version, parameters, optional blocks, context variables, the
  source's message, the history and the log, deleting a group, losing the role), the fingerprint,
  "without a policy, as before", and the service with its audit.
- `packages/db/src/schema.test.ts`: the rules of the four tables.
- `connection-boundary.test.ts`: reading the code, a single module runs queries, and it does so with the
  access decision; every new surface is added to its list.
- `apps/web/src/components/datasets/datasets-ui.test.tsx`: the grid shows a protected column as
  protected, in both languages.
- `apps/web/e2e/acceso-a-datos.spec.ts` (2 walkthroughs): through the API, against Postgres and with the
  real connector. The second one tests the types that do not compare well, names with capitals and
  accents, a repeated column, parameters and a source error that repeats a value from someone else's
  row.
- A check done by hand while building, which is not kept in the repo: each defense was removed one at a
  time (18 changes to the code) and each time some test failed. The review repeated it with 13 more
  changes, to the defenses it reviewed or added, with the same result.

## Changes from the review

Review in another session, with the plan's reviewer model, on 2026-11-18. The read side held: no path
was found by which a row or a column value reaches a response for someone who must not see it. What
changed, each with its test written before the fix:

1. **The source's message is no longer saved when a policy is involved.** The history
   (`query_run.error`) and the log saved it in full, also for a dataset with a policy and for free SQL
   on a connection with policies. Against Postgres it was checked that the message repeats row values
   ("invalid input syntax for type integer: "DOC-9001""). Nobody reads it through the app today, but F4
   requires that a protected value never end up written in the history or the logs, and that could not
   be met later without changing what F1 saves. Now the error class and the connector's fixed message
   are kept; an internal failure keeps its name and stack trace. The same for the error that comes out
   of the engine: an internal failure came out as is and the route logged it in full, with its text, in
   the server output; now it comes out with no text of its own, with the execution number. Checked
   through the route and, in the walkthrough against Postgres, in the server output. Without a policy
   nothing changes. It is a proposal of the review: the cost is that diagnosing a failure of a dataset
   with a policy requires someone with full access to run it again.
2. **The cache key carries the whole decision.** It used not to include what the policy requires of the
   result. Someone with the wildcard got the same key before and after the policy came to name a column
   the result does not return: with a cache, a saved result would have kept being served when the real
   query no longer delivers anything, and rule 3 ("no invalidation is needed") was not true. Who shares
   with whom does not change.
3. **Cache rule 1 said the key "is" the fingerprint and that the cache "does not build another one".**
   The fingerprint does not include the limits the requester asks for, so task 10 could not meet that
   rule without sharing truncated results. It now says the key carries the whole fingerprint and can add
   to it, never remove. And rule 3 also names free SQL.
4. **The engine does not run without being told the decision.** It was an optional argument: a new
   surface that forgot it delivered the whole result, and only a test that reads the code watched for
   that. Now forgetting it neither compiles nor runs.
5. **The door does not trust the decision.** A filter on a column the result does not return was simply
   not applied if the decision did not list it as required, and every row passed. Today the decision
   always comes from `decideAccess`, which lists it; F4 is going to add forms to it.
6. **The editor grid showed a protected column as a column of nulls.** The engine marked it with
   `masked` and the screen did not read it. Now it says "protected", through the language keys.
7. **Missing tests**, with no code change: a parameter, an optional block or a context variable does not
   widen the scope; an error provoked with a parameter does not show the source's message; deleting a
   group or losing the role applies from the next query; and, against Postgres, fixed-length text,
   integers that do not fit in a number, decimals with zeros, reals, names with capitals and accents,
   and repeated columns. In each case the comparison gets it right or the dataset delivers nothing.

What the review leaves noted and did not change:

- The limits in "What this contract does not cover" are real and well stated. Three were added: the new
  connection to the same database, sorting by a sensitive column and the policy that changes while a
  query is running.
- Exploration and the model (F3 and F5) will need to filter at the source, or aggregate inside the
  engine. It is not optional for them, and filtering at the source changes the connector contract (ADR
  0022). This contract does not change, and until then those queries fail closed.
- That someone who manages access can grant themselves the wildcard clashes with F4's "nobody grants a
  permission they do not have" if read literally. It stays as a proposal, with its audit row, for the
  team to decide.

## Approved extension: files (task 17)

> **Note (ADR 0064).** This extension no longer applies. Each files connection has its own schema and
> its own role in the store, and its access is measured on its own, like that of a SQL connection: the
> contract is again the one above, without the extension.

On 18-Nov-2026 the team approved an extension of this contract that comes with task 17: all the files
connections of a space count as a single one for access, because their tables live together in the
materialization store. It is enough for one files dataset to have a policy for nobody without "see
everything" to be able to write free SQL, publish, open the preview or upload a file on any files
connection of that space. A connection of the `sql` family is still measured on its own. The details,
the cost and the alternative that was discarded are in ADR 0040.

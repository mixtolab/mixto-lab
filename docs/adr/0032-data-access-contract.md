# 0032. Data access contract: user attributes, row policies and column classes

Date: 2026-11-18. Status: approved by the team on 18-Nov-2026, after the cold review
(see "Changes from the review", at the end). Proposed by the builder (a one-time
contract). Task 25 of F1. What is marked as a proposal was not asked for.

What was asked: user attributes, row policy and a minimal column class (normal, sensitive,
hidden), applied in the query engine. It is finished when a query of someone without
permission over a row or a column does not return it through any path (model query, free
SQL, cache, export), with a battery of two persons and three policies, and when without a
policy everything behaves like today.

## Decision

### The three pieces

- **User attribute.** A named datum of the space (`region`, `sucursales`), of type
  `text` or `number`. A value is given to a person or to a group: a list of values, or the
  "all" wildcard. What holds for a person is their own plus their groups'.
- **Row policy.** On a dataset: "this column of the result has to be among the
  values of this attribute". A dataset can have several; the row has to meet all of them.
- **Column class.** Each column of a dataset's result is normal, sensitive or hidden.
  - Normal: received by whoever can read the dataset.
  - Sensitive: it arrives with its value only for whoever has the `sensitive_data.view` permission. To the
    others the column arrives empty, marked with `masked` so that nobody takes that emptiness for a
    datum.
  - Hidden: it reaches nobody who reads the dataset. It serves for a column the query
    needs (for example, the one a row policy looks at) and that nobody must see.

### Rules that do not change

1. **Closed by default.** Whoever has no value in an attribute a policy uses receives no
   row. Seeing everything asks for the wildcard, given on purpose. A row with the column empty
   passes no filter.
2. **Without a policy, like today.** A dataset without a policy and a connection without datasets with a policy
   behave exactly as before this contract, also in their fingerprint.
3. **A single door.** The policy is applied by the engine (`executeQuery` of `@mixto/query`), not by
   each surface. What the engine returns is already filtered: there is no intermediate
   result with extra rows or values.
4. **No exceptions by role.** Whoever administers the space also needs the wildcard to
   see all rows.
5. **The policy belongs to the dataset, not to its versions.** Publishing another version or going back to an
   earlier one does not remove it.
6. **If the policy does not match the result, nothing is delivered, to anybody.** If a
   column the policy names is missing, or a row policy's column has a type that is not
   compared with its attribute, the execution fails (`access_policy_not_applicable`). A column
   renamed in a new version is not left unprotected silently.

### How the engine applies it

`decideAccess(política, persona)` of `@mixto/core` returns the decision: which rows (all,
none, or those that meet some filters), which columns arrive empty and which do not arrive. Without a
policy it returns `null`. `executeQuery` receives that decision and passes each row through the door
(`access.ts`) as soon as it reads it, before counting rows and size. That is why:

- The limits count what the person receives. A result does not come out "cut" because of rows they do not
  see, and the history notes the rows they received.
- Whoever receives no row reads none: they keep the columns.
- With a row filter, no row cap is put on the connector (that cap counts before
  filtering). Time and bytes read still rule.

The comparison is the engine's, not the source's: a text is compared exactly (capitals and spaces
count); a number, by its value (`12`, `12.0` and `012` are the same), against columns of type
integer or decimal. The other types are not compared. Columns are searched by their exact name;
if the result brings two with the same name, the rule holds for both.

The query's text is not touched and the dialect is not depended on, so it holds the same for
any source, of today or future.

### The paths

| Path                                                   | What happens                                                                      |
| ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Published version of a dataset                         | Runs with the decision of whoever asks                                            |
| Free SQL: loose query or draft                         | Only runs for whoever has full access to the connection                           |
| Publishing, moving connection or deleting a dataset    | Asks for full access to the connection (to both, if it is moved)                  |
| Choosing whether a dataset is saved, and refreshing it | Asks for full access to the connection (F4 task 3, ADR 0269)                      |
| Cache (task 10)                                        | The decision goes into the key; only what is already filtered is saved. See below |
| Model, export, pages, deliveries, agent                | Do not exist yet. They go in through `runQuery`; their rules are at the end       |

**Full access to a connection.** The engine cannot filter a text it does not know: writing
SQL against a connection is reading what its credential lets one read. That is why free SQL is denied
(`forbidden`, reason `data_access_restricted`) to whoever does not see everything: the wildcard is needed in each
attribute the policies of the datasets of that connection use and, if any has sensitive
or hidden columns, the `sensitive_data.view` permission. Publishing asks the same, because otherwise a
person with limited scope would publish another query on the same connection, without a policy, and
would read through there. Deleting and moving too, because they take the policy with them. Saving a draft or an
unpublished version exposes nothing and does not ask for it. Each rejected attempt at running free SQL
remains in the history. For whoever does have full access, free SQL runs whole, without
filtering: also the draft of a dataset with a policy.

**The source's message.** It can repeat a value of someone else's row (for example, when a
conversion fails). In a dataset with a policy it arrives in the response only for whoever has full
access; for the others, the error's class. The same with the names of the columns of a
policy that does not match. And when there is a policy in between (that of the dataset that runs or, in
free SQL, any of its connection) that message is not saved: in the history and in the log
remain the error's class and the connector's fixed message, and an internal failure remains with its
name and its trace, without its text. The error the engine delivers to whoever called it does not carry it
inside either, not even as a cause: the route notes whole whatever is not an app error, and through there
it would have been left written. Whoever sees the whole connection reads it in the response on running again.
Without a policy it is saved and noted whole, as before.

**A decision that is not said does not run.** `executeQuery` always asks for the decision: without a policy
it is passed `null`. Forgetting it does not compile and, if it still arrives without it, the engine asks the
source for nothing. The door does not trust the decision it receives either: every column it uses (in a
filter, to empty or to remove) has to come in the result, whether or not it lists it as required.

### The cache key

`accessKey(decisión)` of `@mixto/core` gives the part of the key that depends on who looks: the
whole decision in a stable form. It carries the filters with their values, the empty columns,
those that do not arrive and what the policy requires of the result (its columns and the types they
are compared with). It is by scope, not by person: two persons who would receive the same share;
one with the wildcard and another with the complete list, do not. `queryFingerprint` (in
`server/query-run.ts`) already includes it in the fingerprint that goes to the history. Without a policy it adds
nothing.

For task 10, three rules:

1. The key always carries that fingerprint, whole, plus the dataset and its version. The cache can
   add to it what it needs (the limits whoever queries asked for, the connection), but takes
   nothing away or builds the access part again on its own.
2. Only what `executeQuery` returns with that same decision is saved. Never raw rows
   to filter afterwards.
3. The decision is taken on each request, before looking in the cache; and free SQL goes through
   `assertFullConnectionAccess` also before looking. A change of policy or of values
   changes the key on the next request; there is no need to invalidate to be correct.

### What is saved (migration 0012)

`user_attribute` (key and type), `user_attribute_value` (a value or the wildcard, for a
person or a group), `dataset_row_policy` (dataset, column, attribute, operator `in`) and
`dataset_column_class` (dataset, column, `sensitive` or `hidden`). The database requires that the person
be a member and that everything be of the same space; values go away with the person, the group or the
attribute; an attribute a policy uses is not deleted. They are tables, not documents: they carry no
schema version. They are four tables more than the plan counted for F1.

The facts of each decision are read with a single query, so the policy and the values
come from the same picture of the database.

### Permissions and audit

Two new permissions in the catalog, for owner and administrator (proposal):
`data_access.manage` (defining attributes, values and policies) and `sensitive_data.view`. The matrix
goes from 44 to 52 cells.

ADR 0006 says that rows and columns "do not go through `can`". It is still so: which rows and which
columns someone receives is decided and applied by the engine. What is a loose permission, like
any other, is who can see a sensitive column and who administers access.

Each change remains in the audit with its before and its after: `data_access.attribute_created`,
`attribute_deleted`, `grant_set` and `policy_set`.

## Proposals (they were not asked for)

- **Who sees a sensitive column:** a loose permission of the role. The plan did not say it for F1; F4
  refines it with masks by role or group.
- **What whoever does not see it receives:** the column empty and marked, not a column that disappears, so
  that the result has the same shape for everyone.
- **Hidden is for all readers**, also for whoever administers. It is seen only with free
  SQL, which asks for full access.
- **Full access is deduced**, not configured: it comes from the policies and the values.
- **Publishing, moving and deleting ask for full access.**
- **The wildcard is given by whoever administers access, also to themselves.** `data_access.manage` is
  the permission to decide who sees what, so it does not clash with "nobody gives a permission they do not have".
  A connection's first policy takes free SQL away from everyone, also from whoever set it,
  until someone has the wildcard.
- **The policy outside the version**, and the classes with it. F4's reasoning says the class
  goes "next to the result schema"; if it traveled inside the version, going back to an old
  version would lose it.
- **The closed rejection** when the policy does not match the result.
- **Two attribute types** (`text`, `number`) and a single operator (`in`).
- **Filtering in the engine and not in the query.** Wrapping the SQL depends on the dialect (a `;` at the
  end, an unclosed comment, an `order by` inside a subquery) and the connector's contract
  does not declare it. It remains as a speed improvement, never as the guarantee.

## What this contract does not cover

- **It protects against whoever reads, not against whoever writes.** Whoever has full access decides what a
  query delivers: they can rename a column or publish a dataset without a policy.
- **A dataset without a policy on a protected connection stays open** for whoever can
  read it. F4 shows it in its access review.
- **Two connections to the same database** are protected separately. Whoever can create connections and
  knows the database's password reads through a new connection; today those persons are the same ones who
  administer access. With F4's custom roles they stop being so: see "F4, task 16".
- **A parameter that filters by a sensitive or hidden column lets its value be guessed**, and a
  query that sorts by it lets its order be seen. Preventing it asks for reading the SQL: it goes with F4's
  masks (task 18).
- **The query's text and the names of its columns** are seen by whoever edits queries,
  also those of a hidden column. The values, not.
- **A policy that changes while a query runs** holds from the next query: the
  one that already left ends with the decision it left with, at most the time limit.
- **Publishing right while someone sets a connection's first policy** leaves that dataset
  published and without a policy, the same as if it had been published a moment earlier. It is the same case
  of the dataset without a policy above.

## What it costs

- The rows the person does not receive are read from the source all the same. A large dataset of which
  someone sees little takes longer, and may be cut by time. Whoever writes the query can bound it
  with context variables; the policy is still the guarantee.
- To know that a result is not cut one has to read to the end.
- Each execution does one more query to the configuration database.
- A text is compared exactly: `Norte` and `norte` are different values.

## For the tasks that follow

- **10 (cache).** The three rules of "The cache key". Prewarming is by access
  key, with a person's actor. Today's fingerprint does not carry the limits whoever
  queries asked for: a result cut to fewer rows does not serve whoever asks for more, so the cache
  adds them to its key or does not save cut results.
- **11 (queue and cancellation).** A queued job runs `runQuery` with the person's actor,
  read again on running. Its result belongs to that access key: whoever collects it goes through
  the same decision.
- **7 (catalog).** Table and column names are not data. A sample of rows is free
  SQL: it asks for `assertFullConnectionAccess`. On opening a session to read the catalog, the
  `connection-boundary.test.ts` test is going to fail on purpose: the catalog's module is added
  to its list of those that open sessions.
- **14 (result schema).** The schema is measured by whoever writes, with full access, and brings
  the hidden ones: what is offered to build a page does not carry them. The schema change
  warning names the column of a policy that disappeared.
- **15 to 18, 22 and 23 (other sources).** The door does not depend on the source. Loading or refreshing
  data is writing: it asks for full access to its connection. With a row filter the engine asks
  the connector for the highest row cap there is (`Number.MAX_SAFE_INTEGER`): a connector whose
  source does not accept such a cap trims it on its own and keeps delivering in batches.
- **19 (history).** Of a query with a policy in between the history does not have the source's
  message: it has the error's class and the connector's fixed message, which can be shown to
  whoever sees the history. Of a query without a policy it has it whole, and showing it is still
  for whoever edits queries. `bytes_read` speaks of everything that was read, not of what was delivered.
- **24 (load).** Measure also with policies: filtering costs in the engine.
- **F2 (pages).** Each reader runs with their actor, never with that of whoever built the page. The
  widget shows `masked` as "protected", not as empty, as the editor's grid already
  does.
- **F3 and F5 (exploration, model).** A model query only computes over rows already
  filtered: either it aggregates inside the engine, or it pushes the filter to the source with a way of wrapping
  that the dialect declares safe (it changes ADR 0022, the team decides it). It does not filter, sort or
  group by a column empty or hidden for that person. While that is not decided, a query
  that groups over a dataset with a policy and does not bring the policy's column delivers nothing:
  it fails closed, not open. This contract does not change with that decision: the access decision and
  its key are the same, another way of applying them is added.
- **F4, task 17.** Routes and screens on `server/data-access.ts`, "view as", and warning before
  saving a connection's first policy, with the list of that connection's datasets
  that are already published without a policy, because they stay open.
  `{{user.attr.<clave>}}` is reserved to use an attribute inside a query; what the wildcard
  writes remains to be decided.
- **F4, task 16 (persons, groups and custom roles).** Adding someone to a group that has
  values of an attribute is giving them data access. Changing the members of such a group asks for
  `data_access.manage`, or whatever F4 decides in its place. Today nothing in the app changes the members
  of a group. And a custom role that can create connections without being able to administer access
  skips the policies with a new connection to the same database: either those two permissions go together, or
  creating a connection to a destination that already has policies asks for `data_access.manage`.
- **F4, task 18.** Partial masks add forms to the per-column decision. The permission to
  export is separate and is asked before `runQuery`.
- **F4 (deliveries and alerts).** One execution per recipient, with their actor.
- **F5a (agent).** The agent writes free SQL only for whoever has full access. For the
  others it queries published datasets.
- **F6b (links and keys).** They are other forms of actor: without attributes, they receive no rows.

## How it is tested

- `packages/core/src/data-access.test.ts` (25): attributes, the decision, the comparison, the key
  (same scope, same key; another scope, another; the wildcard is not the list; another policy,
  another) and full access. The permissions matrix, with its 52 cells.
- `packages/query/src/access.test.ts` (22): the door inside `executeQuery`, with sessions
  made by hand: what is read, what is asked of the connector, the limits and each rejection, also that
  of a badly built decision or one that was not said.
- `apps/web/src/server/data-access.test.ts` (45), with the real database: two persons by three
  policies with the matrix written by hand, the classes, free SQL, the detours (publishing another
  dataset, deleting, moving, going back to a version, parameters, optional blocks, context
  variables, the source's message, the history and the log, deleting a group, losing the
  role), the fingerprint, "without a policy, as before", and the service with its audit.
- `packages/db/src/schema.test.ts`: the rules of the four tables.
- `connection-boundary.test.ts`: reading the code, a single module runs queries and does so
  with the access decision; every new surface is added to its list.
- `apps/web/src/components/datasets/datasets-ui.test.tsx`: the grid shows a protected
  column as protected, in both languages.
- `apps/web/e2e/acceso-a-datos.spec.ts` (2 walks): through the API, against Postgres and with the
  real connector. The second tests the types that do not compare well, names with
  capitals and accents, a repeated column, parameters and a source error that repeats
  a value of someone else's row.
- A check done by hand while building, which does not stay in the repo: each defense was removed
  one by one (18 changes to the code) and with each one some test failed. The review repeated it with
  another 13 changes, those of the defenses it reviewed or added, with the same result.

## Changes from the review

Review in another session, with the plan's reviewer model, on 2026-11-18. The read side
held: no path was found by which a row or the value of a column arrives in a
response for whoever must not see it. What changed, each thing with its test written before the fix:

1. **The source's message is no longer saved when there is a policy in between.** The
   history (`query_run.error`) and the log saved it whole also for a dataset with a
   policy and for free SQL over a connection with policies. Against Postgres it was checked
   that that message repeats row values ("invalid input syntax for type integer:
   "DOC-9001""). Nobody reads it today through the app, but F4 asks that a protected value not be left
   written in the history or in the logs, and that could not be met later without changing what
   F1 saves. Now the error's class and the connector's fixed message remain; an internal
   failure, with its name and its trace. The same with the error that comes out of the engine: an internal
   failure came out as is and the route noted it whole, with its text, in the server's output;
   now it comes out without text of its own, with the execution's number. Checked through the route and, in the
   walk against Postgres, in the server's output. Without a policy nothing changes. It is a
   proposal of the review: it costs that, to diagnose a failure of a dataset with a policy,
   someone with full access has to run it again.
2. **The cache key carries the whole decision.** Before it did not carry what the policy requires
   of the result. Whoever has the wildcard gave the same key before and after the policy
   came to name a column the result does not bring: with cache, a saved result
   would have kept serving when the real query no longer delivers anything, and rule 3 ("there is no
   need to invalidate") was not true. It does not change who shares with whom.
3. **Cache rule 1 said the key "is" the fingerprint and that the cache "does not build another".**
   The fingerprint does not carry the limits whoever queries asks for, so task 10 could not meet
   that rule without sharing cut results. Now it says the key carries the whole fingerprint and
   can add, never remove. And rule 3 also names free SQL.
4. **The engine does not run without being told the decision.** It was an optional argument: a
   new surface that forgot it delivered the whole result, and only a test
   that reads the code watched it. Now forgetting it neither compiles nor runs.
5. **The door does not trust the decision.** A filter on a column the result does not bring
   was left unapplied if the decision did not list it as required, and all rows passed. Today
   the decision always comes from `decideAccess`, which lists it; F4 is going to add forms to it.
6. **The editor's grid showed a protected column as a column of nulls.** The engine
   marked it with `masked` and the screen did not read it. Now it says "protected", through the language
   keys.
7. **Tests that were missing**, without change to the code: a parameter, an optional block or a
   context variable do not widen the scope; an error provoked with a parameter does not show
   the source's message; deleting a group or losing the role holds from the next query; and,
   against Postgres, fixed-length text, integers that do not fit in a number, decimals with zeros,
   reals, names with capitals and accents and repeated columns. In each case the comparison
   gets it right or the dataset delivers nothing.

What the review leaves noted and did not change:

- The limits of "What this contract does not cover" are real and well said. Three were
  added: the new connection to the same database, sorting by a sensitive column and the policy that
  changes while a query runs.
- Exploration and the model (F3 and F5) are going to need to filter in the source, or aggregate inside
  the engine. It is not optional for them, and filtering in the source changes the connector's contract
  (ADR 0022). This contract does not change, and until then those queries fail closed.
- That whoever administers access can give themselves the wildcard clashes with F4's "nobody gives a
  permission they do not have" if read to the letter. It remains as a proposal, with its audit
  row, for the team to decide.

## Approved extension: files (task 17)

> **Note (ADR 0064).** This extension no longer holds. Each files connection has its
> own schema and its own role in the store, and its access is measured alone, like that of a SQL
> connection: the contract is again the one above, without extension.

The team approved on 18-Nov-2026 an extension of this contract that task 17 brings: all the
files connections of a space count as a single one for access, because their tables live
together in the materialization store. It is enough for one files dataset to have a policy for
nobody without "see everything" to be able to write free SQL, publish, look at the preview or upload a
file in any files connection of that space. A connection of the `sql` family is still
measured on its own. The detail, what it costs and the alternative that was discarded are in
ADR 0040.

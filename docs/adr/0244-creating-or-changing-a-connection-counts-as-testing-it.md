# 0244. Creating or changing a connection counts towards the test limit

Phase and task: Fix

Date: 2026-12-27. Status: built and reviewed. Fix (F1 maintenance;
ES-07 of the [checklist](../security/checklist.md)). Touches sensitive paths:
`apps/web/src/server/auth/rate-limit.ts`, `apps/web/src/server/connection-test-limit.ts` and
`apps/web/src/server/connections.ts`. What is marked as proposal was not approved by the team.

## The problem

[ADR 0125](0125-rate-limit-for-oidc-and-connection-tests.md) put a cap on "Test
connection", but the app opens the network towards a source also through the catalog, the loads and the
queries, with what is saved. Whoever administers connections could change the password of a
saved connection and open its catalog as many times as they wanted, or create a connection per destination
and open it: guess a password or probe destinations without any cap.

## Decision

**The limit is charged on writing where one connects or with what password, not on each path that opens
the source** (proposal: another change spoke of counting the openings). To try another password or another
destination one has to write them, and writing them is creating a connection or changing it. Each new pair of
destination and password costs one unit; opening the same one again teaches nothing more.

- **Creating counts**, for a connection whose connector asks for configuration data. It goes to `ct:u:{persona}`,
  the same key as the tests (60 per hour by default).
- **Changing counts**: the destination, any other readable piece of data or a password. It goes to the three keys of
  a saved test: `ct:u`, `ct:pc` (20) and `ct:c` (60).
- **It does not count** to change the name, the user credentials, the limits or the cache, or to save
  the form without writing a password.
- **It is decided by what is written, never by comparing a password with the saved one.** If writing the correct
  password did not count, with the quota used up one would know which it is because that write goes through and the others
  do not.
- **It is counted without an open transaction.** `updateConnection` looks at the row taken; if it has to count,
  it writes nothing, counts and starts again. What is written is what was counted even if another
  person changes the connection in between.
- **The rejection** is `rate_limited` (429) with `reason: "connection_change_limit"` and the minutes; nothing
  is saved. The connection screen has its text (`connections.errors.changeLimited`).
  The security log notes it with `scope: "connection_write"`.

### Why not on each opening

Charging on the catalog, the load, the preview and the query forced one to know when a password
is already "verified" (a column and a migration), to charge whoever only looks at a page, and to
cover also the background tasks. Each new path that opened a source would have to
remember to charge it. Charging on writing there are two places, and both ask for the guard in their
dependencies: forgetting it does not compile.

## What is assumed, and what happens if it fails

- **That the same configuration leads to the same source.** A server name whose DNS changes
  can take the same saved configuration to another address, and opening it does not count. The port
  stays fixed and private networks remain blocked (ADR 0026): it serves to ask for a port
  at many public addresses, not to guess a password on a chosen source.
- **That the database answers.** The same as in ADR 0125: if it cannot be counted, it is not saved.
- **That a failure after counting leaves one count too many.** A repeated name or a piece of data the
  database rejects spend a unit without saving anything: the safe side.

## What changes for whoever uses the app

- Creating and changing connections spends the same quota as testing them. With the default values, registering
  a connection testing it three times spends four of 60.
- Changing an option that is neither destination nor password (for example, the separator of a file) also
  counts: the app does not tell which piece of data of a connector points where.

## What it does not cover

Queries and loads over an already saved connection are still without a cap of their own: they test nothing
new. The cap of queries per person is another thing.

Creating spends only the per-person cap (60 per hour by default), not the draft ones (30 per
person and 90 per workspace): it is the roomiest way of testing a password, and it has a cap.

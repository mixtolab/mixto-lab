# 0286. The screen warns when a connection is unencrypted and when it will not be queried

Phase and task: F1b · 3

Date: 2026-12-28. Status: approved. The team approved the two contract fields on 28-Dec-2026 and, a second
time, what was added while building them: what the suite asks of every connector, the case of not being able to check the account, the
warning on testing and the two checks of what is declared. F1b task 3, pending items. Completes [ADR 0022](0022-connector-contract.md).

## Context

- With a SQL Server account that can write no query runs (ADR 0253). The connection
  test came out green and only recommended using another one: the person saved the connection and everything failed afterwards.
- "No cifrar" could be chosen with a database on another machine without the screen saying what that means.

The screen knows no connector, so both warnings have to come out of what the connector declares.

## Decision

**Two optional fields in the manifest.** A connector that does not declare them stays the same, so the contract
version does not change.

1. `requiresReadOnlyCredential: true`: the connector does not read or query with a credential that can write,
   nor with one it could not check. SQL Server declares it. It does not go together with `read_only_session`, which promises the
   opposite: querying without writing even if the credential can.
2. `unencrypted: true` on an option of a list: with it nothing goes encrypted. PostgreSQL, MySQL, MariaDB,
   SQL Server and MongoDB declare it on "No cifrar". It is only valid in the connection fields.

**What is seen.**

- If the test passes but that credential is not going to be queried with, the result says so at the top, in red, and below
  explains why: it can write, or it could not be checked. The connection is noted as failed, also in the
  list and in the audit: reaching the source is not enough. The server, which knows the manifest, decides it
  (`refusesQueries`), and sends it in the report as `queriesRefused`.
- On choosing the unencrypted option a warning appears below. It can be chosen anyway.

**The encryption warning does not look at the server typed.** It says "if the server is on another machine". A local
address can be a tunnel to somewhere else and a name can be this very machine: guessing it would silence the warning
just when it is needed.

**The conformance suite checks what is declared.** With the test accounts that write, whoever declares it has
to refuse the read for lack of permission, and whoever does not declare it has to be able to read. That way no connector
stops querying without the screen saying so. It goes inside `connection_test`.

## What is assumed, and what happens if it fails

- **That each connector marks its unencrypted option.** If one does not, the warning is missing and nothing else: the connection
  behaves the same. A test of the app looks, among the installed connectors, for options whose name says there is no
  encryption and requires them to be marked.

## Alternatives

- **Failing the whole test.** Ruled out: the steps did pass, and without them one does not know that the address and the
  password are right.
- **The connector writing the warning.** Ruled out: each one would say the same in other words.

# 0343. The app asks for read committed on every connection

Phase and task: issue #12

Date: 2026-12-31. Status: proposed, not reviewed. It adds to
[ADR 0088](0088-the-database-pool-cuts-what-does-not-answer.md). No migration and no dependency.

## Context

The app did not set an isolation level, so its statements took the database's default. With
`repeatable read` or `serializable`, two writes that cross fail with `40001`, which nothing handles.
Only the migrations (ADR 0061) and a few transactions asked for their own.

## Decision

**1. The pool sets `default_transaction_isolation = 'read committed'`** on each connection, with the
other session settings. A transaction that asks for a level keeps it. The alternative, naming the
level on each transaction, leaves out single statements and whatever is written next.

The session setting also replaces one given in the database address
(`options=-c default_transaction_isolation=…`): there is no way to run the app at another level.

**2. The turn of the migrations keeps naming its own level.** It does not lean on the session.

A stopped process already loses the turn: the session has `idle_in_transaction_session_timeout`
(ADR 0134). It now has a test.

## What is assumed

That the connection keeps its session settings. Through a broker that hands a different server
connection to each transaction they may not hold, as with the other settings of the session.

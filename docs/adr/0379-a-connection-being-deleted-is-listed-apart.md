# 0379. A connection being deleted is listed apart, with why it has not finished

Date: 2027-01-01. Status: accepted, not reviewed. It changes one point of
[ADR 0056](0056-removing-a-connection-without-losing-its-data.md): who sees a marked connection.

## Context

A connection whose deletion was interrupted left the screen while its data was still there. Nobody could
ask again from the app, and why it did not finish was only in the log. ADR 0056 left this open.

## Decision

- **Whoever manages connections sees it**, in a section of its own of the connections screen, with when
  the deletion was asked, why it has not finished and a button that asks for it again.
- **Everything else stays as it was.** It does not come out of `listConnections`, so nothing offers it as
  a source, it has no page of its own and its name is free.
- **A pass that fails notes which storage failed** (`connection.deletion_failure`: `tables` or `files`),
  also when the pass is the queue's. The text of the error is not saved: it can carry addresses and keys,
  and it stays in the log. A pass that only met another one notes nothing.

The public route of the list does not carry these connections.

## What is not covered

A database that is down cannot note its own failure: the screen then says that the data is still being
removed.

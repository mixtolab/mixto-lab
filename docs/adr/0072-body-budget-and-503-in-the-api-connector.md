# 0072. The body budget and the 503 in the API connector

Date: 2026-11-20. Status: accepted, reviewed. Fix (N3). It touches a sensitive
route (`packages/connector-api/src/`): it carries a review of its own. What is marked as a proposal was not
asked for.

## What was happening

1. **The body was read with a response's cap, not with what was left of the budget.**
   `PageWalker.next` called `readBody(response, MAX_RESPONSE_BYTES)` (16 MiB) and only afterwards
   compared the total with `maxBytesRead`. With a 1 MiB budget and an 8 MiB page,
   the 8 MiB were read and the error arrived at the end: in an API that charges per datum, each page that did not
   fit consumed more than the limit allowed.
2. **A 503 with `Retry-After`, repeated until exhausting the retries, came out `unavailable`.** `send`
   treats it as a request to wait (the same as 429) and returns the response on running out, but
   `errorForStatus` only looked at the status and sent every 5xx to `unavailable`. ADR 0036 and the
   comment in `send` said `limit_exceeded`.

## Decision

1. **Each body read carries the smaller of `MAX_RESPONSE_BYTES` and what is left of the
   budget** (`maxBytesRead` minus what was already read; without a budget, only the response cap).
   `readBody` counts chunk by chunk what `response.body` delivers and cuts at the first chunk that
   passes the cap: at most the cap plus that chunk is read, the body is canceled and no more is asked for. The
   error is `limit_exceeded`; if the cap was the budget, the source message is that of the
   budget (`the read went over N bytes`), the same as before. A body that just fits is read.
2. **A single criterion for "the service asks to go slower"**: `isThrottled(status, headers)`
   (429, or 503 with `Retry-After`). `send` uses it (decides whether it waits and retries) and `errorForStatus`
   (decides whether the error is `limit_exceeded`), so they cannot drift apart. A 503 without `Retry-After` is still
   `unavailable` and is not retried. `errorForStatus` now receives the headers; the connection
   test goes through the same function.

### How the compressed body stood (checked)

The door to the network (`createGuardedNetwork`) talks with `node:http` and `node:https`, which do not ask for
`gzip` or decompress: it delivers the bytes just as they come over the network, and the connector does not ask for
`Accept-Encoding`. Today, then, what is read from the network and what the body delivers are the same, and
the cap already counted the right thing. What happens with a service that answers compressed without being
asked (measured with a test through the real door):
with `Content-Encoding: gzip` and an 8 MiB body of spaces (about 8 KiB compressed), the read
counts the compressed bytes, which are those that traveled, and fails on reading them with `configuration`
(`The service did not answer JSON`): `limit_exceeded` does not come out and it is not decompressed in memory. With
a 4 KiB budget `limit_exceeded` comes out; with 64 KiB, `configuration`. The class
`configuration` is the usual one for "it is not JSON", but the message does not say the service sent
something compressed; it is noted in the PR's "Remains open".

The count must not depend on the door not decompressing either: if one day it decompresses,
`response.body` delivers the output of decompressing, which is what takes memory, and the cap has to
count that. That is why `readBody` does both counts: it rejects without reading if the announced `Content-Length`
(what travels over the network) already passes the cap, also with `Content-Encoding`, and counts chunk
by chunk what `response.body` delivers (what comes out of decompressing), cutting at the first chunk
that passes it. There are tests of both things: an encoded body that announces more than the cap is not
read, and one that announces 8 KiB and comes out at 8 MiB is cut on passing 1 MiB.

## Assumptions and what happens if they fail

- **The service sends chunks of reasonable size.** "At most the cap plus a chunk" holds for what
  the stream delivers: a giant chunk in one go would take its size. Node delivers chunks of
  up to 64 KiB from a socket, and a decompressor, of 16 KiB by default. If it fails, more than
  measured is read in that single chunk, but it is cut there all the same and the error is the same: no datum is lost or
  corrupted.
- **The budget is a cap, not an exact account of what the service charges.** What the
  service already sent over the network before it is canceled (what the operating system already had in its
  buffers) cannot be collected. What the connector asked to read is counted.

## For the tasks that follow

- **Task 28 (queryable API connector) and any new read over HTTP:** the cap of each
  body read is `min(MAX_RESPONSE_BYTES, presupuesto que queda)`, and it is read with that cap; do not
  read with the whole cap and compare afterwards. Each page asked for goes through that rule in
  `reader.ts`.
- **Any translation of a status to an error class** goes through `errorForStatus` with the headers, and
  the decision to wait and that of `limit_exceeded` come from `isThrottled`. Do not look at
  `status === 503` separately again.
- If the door to the network starts decompressing, the count is already the right one; what is left is deciding whether
  `Accept-Encoding` is asked for (today no). It is a separate decision.

## Changes from the review

A review of its own (2026-11-20), in another session and from scratch. One serious finding, fixed
with its tests; the minor ones were left in the review report, for an issue.

**The 16 MiB per response cap could be lost (serious: it loosened a check).** In main the
cap of a response always held, and the budget was compared separately. The fix joined them in
a single number, `min(tope, lo que queda)`, but computed it with `Math.max(0, presupuesto − leído)`
and asked `>= tope`: with a budget that is not a number (`NaN`) both computations give `NaN`,
no comparison gives true, and `readBody` received `NaN` as cap and read the whole body. It was
measured through the real door to the network: a 40 MiB body was read complete, and with main's
code it was cut at 16 MiB. The contract does not check `limits` before calling `read`
(`defineConnector` checks only the resource options), so nothing guarantees that number
arrives well formed. It was fixed in both places:

- `readWithinBudget` (`reader.ts`) asks `lo que queda < tope`. Only then does it lower the cap; with
  anything else (a larger budget, infinite or not a number) the response cap
  holds, as in main.
- `readBody` (`service.ts`), which is where the cap is enforced and what task 28 is going to use,
  asks whether it fits (`<= maxBytes`) and cuts if the answer is not yes, both for the announced
  size and for what is counted chunk by chunk. With a cap that is not a number it cuts at the first
  chunk, instead of letting everything through.

Five new tests in `connector.test.ts`; three fail without the fix (the two of `readBody` with
cap `NaN` and the read with budget `NaN`) and two watch that an infinite budget or one larger
than the cap does not remove it either.

**What the review measured and holds** (through the real door to the network, against the simulated
service):

- The door does not ask for `gzip` or decompress: the connector sends `accept`, `user-agent` and the
  credential, nothing else.
- A body sent in one go (8 MiB in one write) reaches the connector in chunks of
  64 KiB at most, so "the cap plus a chunk" holds.
- On cutting by budget the connection is closed: with a 1 MiB budget and a 256 MiB body
  the service managed to send 1.4 MiB (what fit in the buffers) and was left without requests in
  progress. With a stopped reader, the door holds the service back at 1.2 MiB.
- With a `Content-Length` that announces less than it sends (10 bytes announced, 4 MiB
  sent), the door delivers the connector only the 10 announced and the body ends there. How much
  of the rest managed to cross the network was not measured.
- Canceling with the body stopped halfway, or during the wait for a `Retry-After`, ends on the
  spot with the reason of whoever canceled and without requests in progress.
- The six tests the PR says fail with main's code, fail.

**What is worth knowing and was not changed:**

- The budget counts the bodies that are read (the pages with status 2xx). The body of a 429,
  of a 503 or of a redirect is discarded without reading and is not counted, but something crosses the network before
  the connection closes: measured, half a MiB per discarded attempt, with a service that
  sends a large body on its 429. It enters the buffers assumption, further above.
- Today the product does not pass `maxBytesRead` to this connector: outside the tests and the
  conformance suite, the only call to a session's `read` is that of uploaded files
  (`apps/web/src/server/files.ts`), and it does not carry that limit. The budget starts to count
  for real with task 28.

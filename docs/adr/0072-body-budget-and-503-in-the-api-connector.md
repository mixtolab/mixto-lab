# 0072. The body budget and the 503 in the API connector

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed. Fix (N3). It touches a sensitive route
(`packages/connector-api/src/`): it carries a review of its own. Anything marked as a proposal was not
requested.

## What was happening

1. **The body was read with a response's cap, not with what was left of the budget.** `PageWalker.next`
   called `readBody(response, MAX_RESPONSE_BYTES)` (16 MiB) and only afterwards compared the total with
   `maxBytesRead`. With a 1 MiB budget and an 8 MiB page, the 8 MiB were read and the error arrived at
   the end: with an API that charges by the amount of data, every page that did not fit consumed more
   than the limit allowed.
2. **A 503 with `Retry-After`, repeated until exhausting the retries, came out `unavailable`.** `send`
   treats it as a request to wait (like 429) and returns the response when retries run out, but
   `errorForStatus` only looked at the status and classified every 5xx as `unavailable`. ADR 0036 and
   the comment in `send` said `limit_exceeded`.

## Decision

1. **Each body read is capped at the smaller of `MAX_RESPONSE_BYTES` and what is left of the budget**
   (`maxBytesRead` minus what was already read; without a budget, only the response cap). `readBody`
   counts what `response.body` delivers chunk by chunk and cuts at the first chunk that exceeds the cap:
   at most the cap plus that chunk is read, the body is canceled and no more is asked for. The error is
   `limit_exceeded`; if the cap was the budget, the source message is that of the budget
   (`the read went over N bytes`), the same as before. A body that fits exactly is read.
2. **A single criterion for "the service is asking us to slow down"**: `isThrottled(status, headers)`
   (429, or 503 with `Retry-After`). `send` uses it (decides whether it waits and retries) and
   `errorForStatus` (decides whether the error is `limit_exceeded`), so the two cannot drift apart. A
   503 without `Retry-After` is still `unavailable` and is not retried. `errorForStatus` now receives
   the headers; the connection test goes through the same function.

### Where compressed bodies stood (checked)

The network gate (`createGuardedNetwork`) uses `node:http` and `node:https`, which neither request
`gzip` nor decompress: it delivers the bytes exactly as they arrive over the network, and the connector
does not send `Accept-Encoding`. Today, then, what is read from the network and what the body delivers
are the same, and the cap already counted the right thing. Here is what happens with a service that
answers compressed without being asked (measured with a test through the real gate): with
`Content-Encoding: gzip` and an 8 MiB body of spaces (about 8 KiB compressed), the read counts the
compressed bytes, which are the ones that traveled, and fails when parsing them with `configuration`
(`The service did not answer JSON`): `limit_exceeded` does not come out and it is not decompressed in
memory. With a 4 KiB budget `limit_exceeded` comes out; with 64 KiB, `configuration`. The
`configuration` class is the usual one for "not JSON", but the message does not say the service sent
something compressed; it is noted in the PR's "Remains open".

The count must not depend on the gate not decompressing either: if one day it does, `response.body`
delivers the decompressed output, which is what uses memory, and the cap has to count that. That is why
`readBody` does both counts: it rejects without reading if the announced `Content-Length` (what travels
over the network) already passes the cap, also with `Content-Encoding`, and counts what `response.body`
delivers (the decompressed output) chunk by chunk, cutting at the first chunk that exceeds it. There are
tests of both things: an encoded body that announces more than the cap is not read, and one that
announces 8 KiB and expands to 8 MiB is cut once it passes 1 MiB.

## Assumptions and what happens if they fail

- **The service sends chunks of reasonable size.** "At most the cap plus one chunk" holds for what the
  stream delivers: a single giant chunk would take its full size. Node delivers chunks of up to 64 KiB
  from a socket, and a decompressor, of 16 KiB by default. If that fails, more than intended is read in
  that one chunk, but it is still cut there with the same error: no data is lost or corrupted.
- **The budget is a cap, not an exact account of what the service bills.** Whatever the service already
  sent over the network before cancellation (what the operating system already had in its buffers)
  cannot be taken back. What the connector asked to read is what gets counted.

## For the tasks that follow

- **Task 28 (queryable API connector) and any new read over HTTP:** the cap of each body read is
  `min(MAX_RESPONSE_BYTES, presupuesto que queda)`, and the read uses that cap; do not read with the
  full cap and compare afterwards. Every requested page goes through that rule in `reader.ts`.
- **Any translation from a status to an error class** goes through `errorForStatus` with the headers,
  and the decision to wait and that of `limit_exceeded` come from `isThrottled`. Do not check
  `status === 503` separately again.
- If the network gate starts decompressing, the count is already right; what remains is deciding whether
  `Accept-Encoding` is asked for (today no). It is a separate decision.

## Changes from the review

A review of its own (2026-11-20), in a separate session and from scratch. One serious finding, fixed
with its tests; the minor ones were left in the review report, for an issue.

**The 16 MiB per-response cap could be lost (serious: it loosened a check).** In main the per-response
cap always applied, and the budget was compared separately. The fix joined them in a single number,
`min(tope, lo que queda)`, but computed it with `Math.max(0, presupuesto − leído)` and checked
`>= tope`: with a budget that is not a number (`NaN`) both computations give `NaN`, no comparison is
true, and `readBody` received `NaN` as its cap and read the whole body. It was measured through the real
network gate: a 40 MiB body was read in full, whereas with main's code it was cut at 16 MiB. The
contract does not check `limits` before calling `read` (`defineConnector` checks only the resource
options), so nothing guarantees that number arrives well-formed. It was fixed in both places:

- `readWithinBudget` (`reader.ts`) checks `lo que queda < tope`. Only then does it lower the cap;
  otherwise (a larger budget, infinite or not a number) the response cap applies, as in main.
- `readBody` (`service.ts`), which is where the cap is enforced and which task 28 is going to use,
  checks whether it fits (`<= maxBytes`) and cuts unless the answer is yes, both for the announced size
  and for the chunk-by-chunk count. With a cap that is not a number it cuts at the first chunk instead
  of letting everything through.

Five new tests in `connector.test.ts`; three fail without the fix (the two of `readBody` with cap `NaN`
and the read with budget `NaN`) and two check that an infinite budget or one larger than the cap does
not remove it either.

**What the review measured and holds** (through the real network gate, against the simulated service):

- The gate neither requests `gzip` nor decompresses: the connector sends `accept`, `user-agent` and the
  credential, nothing else.
- A body sent all at once (8 MiB in one write) reaches the connector in chunks of at most 64 KiB, so
  "the cap plus one chunk" holds.
- On cutting by budget the connection is closed: with a 1 MiB budget and a 256 MiB body the service
  managed to send 1.4 MiB (what fit in the buffers) and was left with no requests in progress. With a
  stalled reader, the gate holds the service back at 1.2 MiB.
- With a `Content-Length` that announces less than it sends (10 bytes announced, 4 MiB sent), the gate
  delivers only the 10 announced bytes to the connector and the body ends there. How much of the rest
  crossed the network was not measured.
- Canceling while the body is stalled halfway, or while waiting on a `Retry-After`, ends immediately
  with the canceler's reason and no requests in progress.
- The six tests the PR says fail with main's code, fail.

**Worth knowing, not changed:**

- The budget counts the bodies that are read (pages with a 2xx status). The body of a 429, a 503 or a
  redirect is discarded unread and not counted, but some of it crosses the network before the connection
  closes: measured, half a MiB per discarded attempt, with a service that sends a large body on its 429.
  It falls under the buffers assumption above.
- Today the product does not pass `maxBytesRead` to this connector: outside the tests and the
  conformance suite, the only call to a session's `read` is that of uploaded files
  (`apps/web/src/server/files.ts`), and it does not set that limit. The budget only starts to matter
  with task 28.

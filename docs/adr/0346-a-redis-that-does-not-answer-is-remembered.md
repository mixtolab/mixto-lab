# 0346. A Redis that does not answer is remembered

Phase and task: F1

Date: 2026-12-31. Status: accepted.

## What was happening

With Redis stopped or silent, every operation of the cache waited its whole deadline: up to
`REDIS_CONNECT_TIMEOUT_SECONDS` (10) to connect and `REDIS_COMMAND_TIMEOUT_SECONDS` (3) for a reply.
A cached query does several operations one after another, so each query waited 3 to 20 seconds
before going on without cache, and it did so again on the next one. The hourly cleanup called the
cache before pruning the run history, and the failure of that call ended the cleanup there, so the
history was never pruned while Redis was down.

## Decision

- **The Redis adapter remembers that Redis did not answer** (`downMemoryMs`). Meanwhile, its
  operations fail at once, without being sent, with the same error as an unavailable cache. When the
  time is over, one operation goes to find out and the others keep failing at once until it knows.
  Any reply forgets it, also an error reply: Redis is there.
- **The installation's cache remembers it for 5 seconds** (`REDIS_DOWN_MEMORY_MS`). It is not a
  setting: it only has to cover the operations of the requests in flight and be short enough to
  notice the return. Built by hand, without the option, the adapter remembers nothing, as before.
- **It lives in the Redis adapter.** The Postgres cache is the app's own database: if it does not
  answer, the query has a bigger problem than its cache.
- **The hourly cleanup touches the cache and the files last.** A cache that does not answer still
  fails the run, where it is seen, but after what only needs the database is done.

## What it costs

- For up to 5 seconds after Redis comes back, or after a single operation that was not answered in
  time, operations fail at once: queries go to the source and clearing the cache by hand fails.
- The operation that tries again is one of a request: that request waits the deadline if Redis is
  still silent. Probing in the background would spare it, but the first operation after Redis comes
  back would fail, and it may be someone clearing the cache.
- The memory belongs to each process. Each instance finds out on its own.

## What remains open

The rest of the cache part of issue 14: sharing source errors with those waiting, deadlines of the
cleanup, prewarm and refresh.

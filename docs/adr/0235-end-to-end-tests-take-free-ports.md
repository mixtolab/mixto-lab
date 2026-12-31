# 0235. The walks take free ports

Phase and task: Minor, another change

Date: 2026-12-27. Status: in PR.

## Context

The end-to-end walks brought up their servers on written ports (`3100` to `3107`,
`3125` to `3127`). Two runs at once, or a server left over from a cut run, made
the other fail.

## Decision

- No port is written. `e2e/puertos.ts` takes a free one for each server when the
  run starts: the Playwright process, the first to read `env.ts`, leaves them in `FLOWS_PUERTOS` and
  its children use the same ones.
- Each port is held by keeping open the UDP socket of the same number until the process
  dies. Two runs cannot have the same one, not between choosing it and using it either (those of mail,
  provider and images are opened by a walk minutes later). The system releases it by itself: there are no
  lock files left behind.
- Before giving it, it is tested that nobody listens on it, on `127.0.0.1`, `::1` and on all the
  addresses.
- They come from the range 20000 to 29999, which the system does not hand out by itself (neither on Linux nor on macOS), and the
  browser does not block.
- The app the walks launch dies with whoever launched it (an IPC channel), and `serve.ts` exits if
  Playwright dies without warning (its input is closed). Playwright stops it with `SIGTERM`, so that
  it deletes its temporary folders.
- `serve.ts` is launched with `node --import tsx`, not with the `tsx` command: that one puts a process in
  between that kills it if it does not answer the notice within 30 ms, and with the machine loaded it did not manage to
  delete. By the same rule, what a test creates it deletes: its temporary folders, and
  the containers with `docker rm -f -v` (`scripts/tests-leave-nothing.test.mjs`).
- With free ports, two runs on **the same Postgres** were no longer stopped by the port, and
  the second would have deleted the databases of the first, which have the same names. `serve.ts` takes the turn
  of its database while it runs (the server lock that `verify-mixto` already uses): the second
  fails after ten seconds saying why, without touching anything.

## What is assumed

- **Each run at a time has its Postgres**, and its Redis and its bucket if it uses those services. It is
  how one works today. If two share Redis or bucket, their test data may get mixed and a
  walk fail; nothing outside the tests is touched.
- **Nobody from outside asks for just that number** between it being taken and the server opening it. If it happens,
  the app does not start (or the walk says the port is in use) and it is run again.

## Ruled out

- Putting port 0 and asking afterwards: the app needs to know its address (`APP_URL`) before
  starting, and Next's does not accept port 0.
- Choosing a free port and releasing it until using it: two runs may choose the same one.
- A starting number per copy of the repo: it is still a number that repeats.

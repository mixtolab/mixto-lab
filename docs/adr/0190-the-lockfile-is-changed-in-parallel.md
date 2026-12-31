# 0190. `pnpm-lock.yaml` is changed in parallel and goes in one at a time

Phase and task: Orchestrator

Date: 2026-11-27. Status: accepted (the team, 27-Nov-2026). It does not touch product code.

## Context

The rule was that only one task at a time change `pnpm-lock.yaml`, as with migrations. The
F2 widget tasks (13, 14 and 15, and those that follow) each add their package to the repo, and each
new package writes its importer in the lockfile. With the old rule, those tasks went in a queue
although they share no other file, and the M1 was left without work.

A migration and the lockfile are not alike in what matters. Two migrations that cross can
carry the same number or depend on an order, and that is why the second is generated again. The lockfile
is not written by hand: it is what `pnpm install` deduces from all the `package.json`. If two branches
change it, merging main and running `pnpm install` gives the same file that doing the two
tasks in a queue would have given.

## Decision

- Several tasks can change `pnpm-lock.yaml` at once. Migrations are still one at a time.
- Before its control, each task merges `origin/main` and runs `pnpm install`. If the merge conflicts in
  the lockfile, the conflict is not fixed by hand: either of the two sides is taken and `pnpm install`
  writes it again.
- They enter main one at a time, like all. When one enters, the next repeats the merge and
  `pnpm install` before its control.

## What makes it safe

The control installs with `pnpm install --frozen-lockfile` over the tree merged with main. If the
lockfile does not correspond to the `package.json` of that tree, because someone skipped `pnpm install`
after merging, the first step comes out red and nothing goes in.

## What is assumed

It is assumed that `pnpm install` over an existing lockfile only resolves what changed and leaves the
other versions as they were. If it were not so, some dependency would go up in version without anyone
asking for it; the diff of the lockfile in the PR leaves it in sight and the tests run with those
versions, so nothing is lost or corrupted.

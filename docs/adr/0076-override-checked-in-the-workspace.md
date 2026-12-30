# 0076. Watched `override` in the workspace: `pnpm-workspace.yaml` is read fail-closed

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed (boundary F1-1).

Other pending items (serious ones of the review of boundary F1-1). It touches `scripts/check-supply.mjs`, which
watches the supply chain (ADR 0049, rule 1).

## What was wrong

1. Another change moved the `override` from `package.json` to `pnpm-workspace.yaml`, which is
   where pnpm 10.28 reads it. `check:supply` still looked only at `package.json`: an `override` with a
   range (`^0.25.0`) in the new file passed green. Rule 1 of ADR 0049 was left uncovered
   precisely where pnpm applies the value.
2. In `package.json`, `pkg.pnpm?.overrides ?? pkg.overrides` looked only at the first of the two
   places that existed, and did not look at `resolutions`, which pnpm also reads.
3. The entry of task 16 in the internal log had lost the heading
   `### Revisión` and the first line of the paragraph. It was restored by copying them from `b70324b`.

## Decision

`check:supply` checks `pnpm-workspace.yaml` with a reader of its own, without a new dependency (a
new dependency changes `pnpm-lock.yaml`, and the reader needed is small).

**How it is read.** `parseWorkspaceYaml` understands only what that file uses: maps by indentation,
lists with a dash, keys and values with single or double quotes or without them, and comments (whole
line or at the end). **What it does not understand it rejects with an error and the control fails**: inline braces or
brackets, anchors and aliases, `|` and `>` blocks, tags, tabs, values on several
lines, repeated keys, unclosed quotes, nested list items. That is why it is robust
against a change of shape of the YAML: it never misreads silently. A new shape breaks the
control (red, with the line number), it does not leave it blind. Comments and quotes do not
change what is read.

**What is required.**

- `overrides`, `catalog` and each catalog of `catalogs`: every version must be exact (the same
  rule as always, `EXACT_SEMVER`). The message says the file, the field, the package and what it
  found.
- Any other first-level field fails with "is not checked by check:supply", except
  `packages` and the build lists (`onlyBuiltDependencies`, `ignoredBuiltDependencies`,
  `neverBuiltDependencies`), which fix no versions. So a new field pnpm applies
  (`patchedDependencies`, `packageExtensions`, etc.) does not pass without someone reviewing it and
  adding it to the control.
- In `package.json` the three places pnpm reads are looked at: `pnpm.overrides`, `overrides` and
  `resolutions`, all of them, not the first that exists.

## What is assumed and what happens if it fails

It is assumed that `pnpm-workspace.yaml` will stay simple. If it stops being so, the control turns
red and asks to review it; it does not lose or corrupt data. The cost is that a new legitimate field
requires touching `check-supply.mjs`: that is the purpose.

## For the tasks that follow

- Whoever adds a field to `pnpm-workspace.yaml` adds it to `check-supply.mjs` too (to
  `WORKSPACE_PLAIN_KEYS` if it fixes no versions, or with its rule if it does) and to its test.
- If the file's shape grows a lot (anchors, nested lists), it is worth moving to a YAML
  library fixed in the lock, with a warning to the team about the change of `pnpm-lock.yaml`.

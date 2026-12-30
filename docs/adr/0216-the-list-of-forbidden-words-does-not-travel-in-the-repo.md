# 0216. The list of own forbidden words does not travel in the repo

Phase and task: Publishing

Date: 2026-12-26. Status: in main, not reviewed.

## Context

`pnpm check:agnostic` watches that no names of customers or of other people's products get in. It kept them
as SHA-256 in `scripts/agnostic.config.json`. With the repo open that no longer serves: the fingerprint of
a short word is guessed by trying words, so the list publishes what it wants to hide.

## Decision

- `blockedHashes` stays empty in the repo. Only words that can be public go there.
- The own list comes in through `MIXTO_BLOCKED_HASHES` (fingerprints separated by commas or spaces) or through
  `scripts/agnostic.local.json` (`{ "blockedHashes": ["..."] }`), which git ignores.
- In GitHub Actions it is the secret `MIXTO_BLOCKED_HASHES`.
- A badly written list gives an error. The result says how many words it watched.
- It is compared word by word. A two-word name needs the fingerprint of the one that
  distinguishes it and that of the joined form. A common word of the code would give false warnings: it does not go.

## What is assumed

That whoever has a list of their own leaves it set on each machine where the check runs. If it is missing,
the check passes watching zero words and says so in its output: no data is lost, but a
name could get in without warning. A PR from a fork does not receive the secret; the run
on main watches it.

> **Note of 2026-12-27 (ADR 0260).** The "run on main" watched nothing if the secret was not
> set: it came out green with zero words. Now, without an own list, the check always warns,
> and on a push to main of a repo that is not a fork it fails and asks for `MIXTO_BLOCKED_HASHES`. In a PR it only
> warns, because those of a fork do not receive the secret. The list of the repo does not count as an own list.

# 0005. Schema version in saved documents

Phase and task: F0 · 18

Date: 2026-11-17. Status: accepted. Adjusted in the review of 2026-11-17.

## Decision

Every document the app saves in JSON (theme; later pages, datasets and model) carries `schemaVersion` at
the root. It is a reserved key: no schema declares it. The documents are defined in `@mixto/core` with
`defineDocument` and registered in `packages/core/src/registry.ts`.

A published version is frozen: its schema is saved as JSON Schema in
`packages/core/schemas/<tipo>.v<N>.json`. Changing the shape requires a new version with its
conversion from the previous one. A version counts as published once it enters the main
branch.

### On reading

- A document from an earlier version is converted in memory, one step at a time, up to the current one.
  Each step is validated against the schema of the version it arrives at.
- A document from a version newer than the app is rejected with the reason `newer_version`. The app does
  not guess at it or trim it. The document is not damaged: updating the app fixes it, and whoever reads
  it must not save over it.
- A document without a version, or whose version is not an integer starting at 1, is rejected
  (`missing_version`). So is one that does not match the version it declares (`schema_mismatch`).
  Unknown keys are not silently dropped: the document is rejected.
- If the document was valid and the conversion fails, the error is the app's (`internal`, reason
  `upgrade_failed`), not the document's.

The reason goes in the error's `details.reason` and is read with `documentErrorReason`.

### The automatic rule

It runs in "Tests" (`documents.contract.test.ts`) and requires, for each registered document:

1. Plain schemas: no function-based validations, no rewriting of values, no regular expressions with
   flags, no default values, and objects that reject unknown keys. None of that shows up in the frozen
   copy, so it could change without the rule noticing.
2. Each version's schema matches its frozen copy.
3. Each version has at least one example in `packages/core/fixtures/<tipo>/v<N>-<nombre>.json`.
4. Each example of an earlier version has a counterpart in the next version, with the same name, and
   that counterpart is exactly what the conversion produces. The result of each conversion is written
   down, checked when it is added and cannot change afterwards.
5. Every example opens in the current version; opening and saving a current document leaves it
   unchanged.
6. There are no extra frozen copies or examples, and every `defineDocument` in the repo is registered.

`UPDATE_SCHEMAS=1 pnpm --filter @mixto/core test` writes the missing copies and pairs.
It never overwrites a file. The rule has its own test with made-up documents
(`documents.contract-rule.test.ts`).

## Why

Anyone who has been using their installation since F1 must not lose what they saved when a schema
changes.

## What this implies

- Rolling back to an earlier version of the app: documents saved after the update stay in the new
  version, and the earlier app rejects them. Rolling back requires restoring the backup (tasks 14 and
  19). With two instances, all must be on the same version before anyone saves.
- Rewriting the old documents in the database is F6's work (tasks 4, 5 and 34).
- The rule compares against what Zod writes as JSON Schema. If a new version of Zod writes it
  differently, the copies fail even though the schema has not changed: this is resolved in the same
  change that upgrades Zod, by showing that only the way it is written differs.

## Pending (proposals)

- Have the automatic check reject a change that modifies or deletes already published files in `schemas`
  and `fixtures`. Today this is caught in the review of the change; no rule blocks it.
- Have the database require `schemaVersion` in the columns that store documents (today, `theme.tokens`).

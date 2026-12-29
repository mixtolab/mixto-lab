# 0005. Schema version in saved documents

Date: 2026-11-17. Status: accepted. Adjusted in the review of 2026-11-17.

## Decision

Every document the app saves in JSON (theme; later pages, datasets and model)
carries `schemaVersion` at the root. It is a reserved key: no schema declares it. The
documents are defined in `@mixto/core` with `defineDocument` and noted in
`packages/core/src/registry.ts`.

A published version is frozen: its schema is saved as JSON Schema in
`packages/core/schemas/<tipo>.v<N>.json`. Changing the shape requires a new version with its
conversion from the previous one. A version counts as published once it enters the main
branch.

### On reading

- A document of a previous version is converted in memory, step by step, up to the current one.
  Each step is validated against the schema of the version it arrives at.
- A document of a version newer than the app is rejected with the reason `newer_version`.
  It is not guessed or trimmed. It is not a damaged document: it is fixed by updating the app, and
  whoever reads it must not save over it.
- A document without a version, or with one that is not an integer from 1, is rejected
  (`missing_version`). One that does not fit the version it declares, too
  (`schema_mismatch`). An unknown key is not silently discarded: it is rejected.
- If the document was valid and the conversion fails, the error is the app's (`internal`,
  reason `upgrade_failed`), not the document's.

The reason goes in the error's `details.reason` and is read with `documentErrorReason`.

### The automatic rule

It runs in "Tests" (`documents.contract.test.ts`) and requires, for each registered document:

1. Plain schemas: without validations made with functions, without rewriting the value, without
   regular expressions with flags, without default values and with objects that reject unknown
   keys. None of that is written in the frozen copy, so it could
   change without the rule noticing.
2. Each version's schema is equal to its frozen copy.
3. Each version has at least one example in `packages/core/fixtures/<tipo>/v<N>-<nombre>.json`.
4. Each example of a previous version has its pair in the next version, with the same
   name, and that pair is exactly what the conversion delivers. The result of each
   conversion is written down, checked on adding it and cannot change afterwards.
5. Every example opens in the current version; opening and saving a current document leaves it equal.
6. There are no extra frozen copies or examples, and every `defineDocument` of the repo is registered.

`UPDATE_SCHEMAS=1 pnpm --filter @mixto/core test` writes the missing copies and pairs.
It never overwrites a file. The rule has its own test with made-up documents
(`documents.contract-rule.test.ts`).

## Why

Whoever uses their installation since F1 cannot lose what they saved when a schema changes.

## What this implies

- Going back to a previous version of the app: documents saved after updating
  remain in the new version and the previous app rejects them. Going back requires restoring the
  backup (tasks 14 and 19). With two instances, all must be on the same version before
  someone saves.
- Rewriting the old documents in the database is F6's work (tasks 4, 5 and 34).
- The rule compares against what Zod writes as JSON Schema. If a new version of Zod writes it
  differently, the copies fail without the schema having changed: it is solved in the
  same change that raises Zod, showing that the difference is only one of writing.

## Pending (proposals)

- That the automatic check reject a change that modifies or deletes already published files
  of `schemas` and `fixtures`. Today that is seen in the change's review, no rule blocks it.
- That the database require `schemaVersion` on the columns that store documents (today `theme.tokens`).

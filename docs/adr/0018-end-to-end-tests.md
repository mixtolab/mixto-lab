# 0018. End-to-end walks in the automatic check

Phase and task: F0 · 16

Date: 2026-11-17. Status: accepted. Task 16 of F0. Anything marked as a proposal was not requested.

## Decision

- **Playwright, pinned to a fixed version** (`@playwright/test` 1.63.0 in `apps/web`). It is what the
  plan sets for flows. The walkthroughs live in `apps/web/e2e/*.spec.ts` and Vitest does not touch them
  (`exclude` in `vitest.config.ts`): they need the built app, a database and a browser, so they are not
  part of `pnpm test`.
- **Five walkthroughs, one per file**, those in the task's done condition: first startup, signing in and
  out, inviting and accepting, changing a role and removing a member, and changing the theme. Each one
  starts from the empty installation and goes through the screen as a person would: it takes no
  shortcuts into the database, except in one case (see below).
- **Against the built app, not development mode.** `e2e/serve.ts` creates a new database
  (`mixto_flows`), applies the migrations and starts the app with made-up variables. Playwright starts
  it and shuts it down itself. That way the walkthroughs test what gets deployed.
- **One at a time.** They all share one installation; each walkthrough empties it before starting
  (`resetInstallation`). The audit log cannot be emptied because the database prevents it, and that
  reset is the only place in the repo that bypasses it: `session_replication_role = replica` is set only
  in this test database, and only while emptying.
- **The theme is changed by writing to the database** because the theme editor arrives in F3. It is what
  the editor will do: a new color in the database shows on the next request, without recompiling. Once
  the editor exists, the walkthrough will use its screen.
- **Texts are looked up in Spanish**, the language the walkthroughs' browser runs in. Changing an
  interface text breaks a walkthrough on purpose: the walkthrough states what the person sees. A text
  change comes with the fix to the walkthrough.
- **A job of its own in the automatic check ("Flows")**, with Postgres 16, which builds the app,
  installs the browser and runs the walkthroughs. If it fails, it uploads the report and the
  screenshots. It is blocking like the others. No retries: a walkthrough that fails now and then is a
  defect, not a formality.
- **The data are made up** (`e2e/helpers.ts`): people with example emails, a test space and keys that
  open nothing outside that database.

## Proposals (not asked for in the plan)

- **The flows job is the seventh** of the automatic check, on top of the six that already existed
  (agnosticism, lint, types, tests, build and migrations).
- **Measuring the bar with the same setup** (`pnpm --filter @mixto/web medir`, `e2e/medir-vara.ts`): it
  reuses the walkthroughs' startup and first startup to measure times, weight and contrast. The results
  go to the internal log.
- **Two extra walkthroughs** inside the files above: the ten failed attempts that block the next one (in
  "signing in and out") and changing the language (in "changing the theme").

## What follows

Task 20 adds its two walkthroughs (password recovery with and without email) to these five. Each phase
that adds a screen used daily adds its own; the walkthroughs do not replace each piece's tests, they
complement them.

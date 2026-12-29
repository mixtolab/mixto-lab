# 0018. End-to-end walks in the automatic check

Date: 2026-11-17. Status: accepted. Task 16 of F0. What is marked as a proposal was not asked for.

## Decision

- **Playwright, with the fixed version** (`@playwright/test` 1.63.0 in `apps/web`). It is what the plan
  fixes for flows. The walks live in `apps/web/e2e/*.spec.ts` and Vitest does not touch them
  (`exclude` in `vitest.config.ts`): they need the built app, a database and a browser, and for
  that reason they are not part of `pnpm test`.
- **Five walks, one per file**, those of the task's condition: first startup, signing in
  and out, inviting and accepting, changing a role and removing a member, and changing the theme. Each one
  starts from the empty installation and goes through the screen as a person would: it does not invent
  shortcuts to the database, except in one case (see below).
- **Against the built app, not against development mode.** `e2e/serve.ts` creates a new
  database (`mixto_flows`), applies the migrations and starts the app with made-up variables.
  Playwright brings it up and shuts it down on its own. That way the walks test what is deployed.
- **One at a time.** They all share one installation; each walk leaves it empty before
  starting (`resetInstallation`). The audit log does not let itself be emptied because the database
  prevents it, and that emptying is the only place in the repo that skips it: in this test database, and only
  during the emptying, `session_replication_role = replica` is set.
- **The theme is changed by writing in the database** because the theme editor arrives in F3. It is the same
  that editor will do: a new color in the database is seen on the next request, without
  recompiling. When the editor exists, the walk moves to using its screen.
- **Texts are searched in Spanish**, the language the walks' browser runs in.
  Changing an interface text breaks a walk on purpose: the walk says what the person
  sees. A text change goes with the fix of the walk.
- **A job of its own in the automatic check ("Flows")**, with Postgres 16, which builds the
  app, installs the browser and runs the walks. If it fails, it uploads the report and the screenshots.
  It is blocking the same as the others. Without retries: a walk that sometimes fails is a
  defect, not a formality.
- **The data are made up** (`e2e/helpers.ts`): people with example emails, a test space
  and keys that open nothing outside that database.

## Proposals (not asked for in the plan)

- **The flows job is the seventh** of the automatic check, besides the six there already
  were (agnosticism, lint, types, tests, build and migrations).
- **Measuring the bar with the same setup** (`pnpm --filter @mixto/web medir`,
  `e2e/medir-vara.ts`): it reuses the startup and the first startup of the walks to measure
  times, weight and contrast. The results go in the internal log.
- **Two extra walks** inside the files above: the ten failed attempts that
  block the next one (in "signing in and out") and the language change (in "changing the theme").

## What follows

Task 20 adds its two walks (recovering the password with and without email) to these five.
Each phase that adds a screen of daily use adds its own; the walks do not replace the
tests of each piece, they complete them.

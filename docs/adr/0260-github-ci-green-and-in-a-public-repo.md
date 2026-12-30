# 0260. The GitHub CI, green and ready for a public repo

Phase and task: -

Date: 2026-12-26. Status: proposed, not reviewed. It closes another change. Touches sensitive paths
(`.github/workflows/`), so it goes through its own review.

## What was happening

The CI was red on main (9934499) and it covered everything: two script tests failed before
`pnpm test` got to the package tests, which because of that never ran on GitHub.

1. The tests that install a copy of the repo resolved without network (`pnpm install --offline`). Resolving
   again asks for the version index of each package, which a freshly installed machine does not have.
2. The reference captures of the components were only for macOS.
3. The viewer's variables walk read the view before the app had handled "back".
4. In `en-IN` the afternoon mark depends on the language data of Node: "pm" in the official Node
   (CLDR 48: the image that is delivered and CI) and "PM" in that of Homebrew (CLDR 49).
5. With one package running next to another, tests of half a second went past the 5 s of their deadline.

## Decision

- **Those installs use `--prefer-offline`**: the saved index and the network only for what is missing.
  What they check (that it installs without a connector's folder or with a new widget) does not change.
- **The browser of the walks runs in the official Playwright image**, with the version of the
  repo and pinned by its digest (`scripts/e2e-browser.mjs`). The app, the database and the
  walks stay on the machine and the browser reaches them through its connection (`exposeNetwork`). The
  Linux captures are drawn there, in CI and on regenerating them, also from a Mac. The macOS ones
  stay as they were.
- **They are retaken with `pnpm capturas:linux`** (it asks for Docker and the Postgres of the walks): it builds the
  app, raises the browser, runs the walks with captures and switches it off. It rewrites only the
  Linux ones that changed or are missing, and each difference is looked at before saving it. A test checks
  that there are no captures in a walk that the command does not run.
- **The expected text of `en-IN` comes from the CLDR version** of the Node that runs. Each version still
  requires the exact text. It corrects what ADR 0164 said: the official Node 24.22.3 brings CLDR 48,
  not 49.
- **In CI the tests run one package at a time** (`TURBO_CONCURRENCY=1`, `COMPUERTA_PARALELO=1`).
  Each vitest already uses all the cores. The "Pruebas" job goes from a cap of 30 to 120 minutes: on 4
  cores the gate alone took 35.
- **"Flujos" goes from a cap of 20 to 45 minutes.** On 4 cores the walks alone took between 12
  and 13 minutes; with installing, building and downloading the browser image it came close to 20, and with the
  private repo the machine has 2 cores.
- **Two deadlines go up because the work is what the test needs** (ADR 0207): starting two
  processes with the app (`query-run-prune.test.ts`, 60 s) and deleting the copy of the repo with everything
  installed (`crear-conector.test.ts`, 120 s). Neither of the two looks at time.
- **For a public repo**: the workflow runs with `pull_request` (never `pull_request_target`) and with
  read-only permission. The only secret is `MIXTO_BLOCKED_HASHES`, the private list of forbidden
  words (ADR 0216): only the step of that rule reads it and a PR from a fork does not receive it. Now
  besides the actions are pinned by their commit and `checkout` does not leave the token stored in the repo.
- **The private list is mandatory on main.** As PRs from outside do not receive it, the run on
  main is the one that watches them: on a push to main of a repo that is not a fork the check fails without it
  (`MIXTO_REQUIRE_BLOCKED_HASHES`). In the other cases it warns. Before it came out green without watching anything.
- **The check runs also if it is called through a link.** It resolves the path it is called with before
  comparing it: without that, on macOS (the temporary folder is behind a link) it came out green without
  checking anything.

## The server image does not repeat the type check

On a Mac with 4 GB for Docker, building the image ran out of memory in the type check.
Measured on 4 cores, adding up what cannot be freed (`rss` and `shmem` of the container):

| Build           | Highest | With a 3 GB cap | With a 2 GB cap |
| --------------- | ------- | --------------- | --------------- |
| With type check | 3.5 GB  | it is cut       | it is cut       |
| Without it      | 2.2 GB  | it passes       | it is cut       |

The Dockerfile puts `MIXTO_BUILD_SKIP_TYPECHECK=1` and the Next configuration does not check types
only in that case. The CI jobs "Tipos" and "Build" still check them, and a test
(`deploy/dockerfile.test.mjs`) fails if they are removed. Whoever builds the image with code of their own (a
connector of theirs) has to run `pnpm typecheck`: a type error no longer stops the image.

## What is assumed, and what happens if it fails

- **That the same image draws the same on any amd64 machine.** If not, the walk goes red and
  shows the difference.
- **That on raising Playwright the image is changed.** A test compares the two versions.
- **That the pinned actions are raised by hand** when needed: they do not receive fixes by themselves.
- Nothing of this stores or touches data.

## Left open

- **`NODE_OPTIONS=--max-old-space-size` cancels the memory cap of the shape threads** (ADR 0175):
  with that option, `resourceLimits` does not apply and a thread grows up to that value. Three tests
  of `shape-runner` and `worker-pool` show it, which go red on a machine with that variable set (the sessions
  in the cloud). CI and the image do not set it. It belongs to the product and is not fixed here.
- Other scripts compare their path without resolving the link and, called through one, exit without doing anything.
- Repo settings that do not live in the code: asking for approval to run the CI of whoever contributes for
  the first time, and marking the jobs as required on main.

> **Note of 2026-12-27.** The other scripts already ask the same in a single place,
> `deploy/direct-call.mjs`, which resolves links; the image's scheduler carries it at its
> side. A test fails if a script goes back to comparing `argv[1]` on its own. `import.meta.main`
> is not used: it does not exist before Node 24.2 and there the script would do nothing either, and the repo
> admits from 24. The generator of the password list, inside `apps/web`, cannot
> import from outside its package and resolves the path itself.

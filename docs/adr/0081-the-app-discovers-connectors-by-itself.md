# 0081. The app discovers installed connectors by itself

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed (boundary F1-2; see "Changes from the review", at the end).

Task 27 of F1. **The team approved on 2026-11-20** way out A of "What clashes", which
changes a rule of `CLAUDE.md`. Anything marked as a proposal was not requested.

## What was happening

Adding a connector forced touching two files of the app: the dependency in
`apps/web/package.json` and a line in `INSTALLED` of `apps/web/src/server/connectors.ts` (ADR 0044
left that measured and open). The done condition of task 27 is that adding one only change
its folder and the lockfile.

## What clashes

The rule of `CLAUDE.md` ("each package declares in its `package.json` the repo packages it uses",
which `scripts/check-deps.mjs` checks) asks for the change the task wants to avoid: to import
`@mixto/connector-x` the app has to have it as a dependency, and a generated file can write
the `import` but does not make it resolvable. Ways out that were seen: (A) that `.pnpmfile.cjs` add the
connectors to the app on installing; (B) an exception to the rule with links made outside pnpm; (C)
leaving the line by hand. The team approved A: the declaration is still real (pnpm installs it and the
lockfile saves it), and the rule is refined instead of loosened.

## Decision

1. **A single rule of what a connector is** (`scripts/connectors-installed.cjs`): the folders
   `packages/connector-*` with a valid `package.json` whose name is `@mixto/connector-<carpeta>`, in a
   fixed order by name. `.pnpmfile.cjs`, the generator and `check-deps` use it; nothing repeats the
   list. The template is skipped via `mixto.template: true` in its `package.json` (`pnpm connector:new`
   removes it from the copy). A folder with only installation leftovers (`node_modules`, which git
   leaves behind when switching branches) does not count as a half-made connector.
2. **`.pnpmfile.cjs`** (`readPackage`, only for `@mixto/web`): adds each connector as `workspace:*`.
   `apps/web/package.json` no longer lists them. The lockfile stores the real dependencies of `apps/web`
   and the fingerprint of the pnpmfile (`pnpmfileChecksum`).
3. **The app's registry is generated**: `scripts/generate-connectors.mjs` writes
   `apps/web/src/server/connectors.generated.ts` (not committed: `.gitignore`) with an `import * as` per
   connector and its creation function. `build`, `dev`, `test` and `typecheck` of `apps/web`
   (`package.json`) run it on their own, and turbo regenerates it even on a cache hit (see "Changes from
   the review"). The connector names its creation function in its `package.json` (`mixto.factory`),
   without touching its code. `connectors.ts` no longer names any connector: it builds the registry with
   `buildConnectorRegistry`.
4. **Clear errors at build time, never a silently different registry**: a half-made connector (without
   `package.json`, broken JSON, a name different from its folder, without `mixto.factory`, without an
   entry file) stops the generator and `pnpm install` (the pnpmfile throws), with **all** the problems
   listed; one that `pnpm install` has not linked yet says "run `pnpm install`"; a function that does
   not exist, or two connectors with the same `id`, throw when the registry is built and name the
   packages.
5. **`check-deps` is not loosened**: for `apps/web`, what is declared is its `package.json` plus what
   the rule adds, and it is compared with the `apps/web` importer of `pnpm-lock.yaml`: it fails if the
   lockfile does not install exactly that (a connector without an updated lockfile, or one too many). An
   import of a repo package that is neither declared nor a connector still fails.
6. **`next.config.ts`** reads from `node_modules/@mixto` (what pnpm linked to the app) which packages to
   compile, instead of `package.json`, because some dependencies are no longer listed there.
7. **Server mode image**: `COPY . .` already brings `.pnpmfile.cjs` and the module it loads, and
   `pnpm fetch` does not need them (it only reads the lockfile); the installation with a frozen lockfile
   does run them. A quick test (`deploy/dockerfile.test.mjs`) makes sure `.dockerignore` does not
   exclude them.
8. **`CLAUDE.md`**: the rule now says that `.pnpmfile.cjs` adds the connectors to the app.

## Care of the supply chain (ADR 0049)

`.pnpmfile.cjs` is code that runs on the machine of whoever installs. So it is short, only reads repo
files (`packages/*/package.json`), does not use the network or execute anything from the package, and
its fingerprint (`pnpmfileChecksum`) goes in `pnpm-lock.yaml`. It was checked that
`pnpm install --frozen-lockfile` fails with `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH` if the pnpmfile changes
without the lockfile (the template test repeats it). **Limit**: the fingerprint covers `.pnpmfile.cjs`,
not `scripts/connectors-installed.cjs`, which it loads. If that rule changes the list of connectors, the
lockfile stops matching the app's dependencies and `pnpm install --frozen-lockfile` and `check-deps`
fail; if it changes without altering the list (for example, what is validated), nothing detects it.
Neither of the two files is yet in `docs/templates/sensitive-routes.txt`: **proposal** to add them, so
that a change to them carries its own review. This PR goes through that review because it says so.

## Turbo

The app no longer declares the connectors in its `package.json`, so turbo does not see them as a
dependency of its own: with nothing else done, changing a connector left the app's `build`, test and
`typecheck` as cache hits. It was measured (the hash of `@mixto/web#build` did not change on editing a
connector) and was fixed with `apps/web/turbo.json`, which names as inputs the rule and the code of the
repo's packages; with that the hash changes on editing a connector, on adding one and on editing a
package a connector uses. `scripts/turbo-connectors.test.mjs` measures it with a real turbo (see
"Changes from the review").

**Note of 26-Nov-2026:** the `test` task no longer uses turbo's cache, neither in the app nor in any
package. Since that review, `build` and `typecheck` do not use it either: what this ADR says about saved
results no longer holds for any task. The inputs remain because `scripts/turbo-connectors.test.mjs`
measures their hash ([ADR 0165](0165-tests-run-without-the-turbo-cache.md)).

## What is assumed

- That the package name is `@mixto/` plus that of its folder. If not, the build stops.
- That the app must include **all** the repo's connectors. An installation that wants only some is not
  covered: it would be another decision (proposal: a field in the installation's configuration that
  filters the registry, without touching packages). To do it today, you delete the folder.
- That `pnpm install` runs before `build`/`test`/`dev`. If not, the generator says so instead of failing
  with a `Module not found`.

## For the tasks that follow

- A new connector (22, 23, 28...) is created with `pnpm connector:new`, which already leaves
  `mixto.factory`; it is not registered in the app. The only change committed outside its folder is
  `pnpm-lock.yaml`.
- `pnpm install` is mandatory after creating the folder; without it, the app does not link it.
- Never again name a connector in `apps/web` (code or `package.json`): the template test
  (`verificacion/crear-conector.test.ts`) fails if it appears.
- Walkthroughs and tests that want a registry of their own still use
  `globalThis.__mixtoConnectorRegistry` (`e2e/conectores-de-prueba.ts`).
- If an installation needs to choose its connectors, see "What is assumed".
- `deploy/server/image-connectors.test.mjs` (`pnpm test:server-image`) requires a case per installed
  connector (ADR 0046): a new connector makes that test fail until it has its case. It is not a change
  to the app and the template test does not measure it, but it is still a file outside the connector's
  folder: this remains open, see the PR.

## Changes from the review

A review of its own (2026-11-20), in another session and from scratch. Three serious findings,
fixed in the review PR, each with a test that fails without the fix. The minor ones
were left in the review report, for an issue.

**What the review changed**

1. **The registry was left stale, or missing, on a turbo cache hit.** The generator ran inside the
   `build`, test and `typecheck` scripts; if turbo considers the task up to date, the script does not
   run. Reproduced: with `typecheck` already cached, deleting `connectors.generated.ts`, or leaving it
   with one connector too many, and running again gave "FULL TURBO" and the file stayed as it was. And
   with real branches, in a copy: `typecheck` on a branch with four connectors, switching to one with
   five, install and `typecheck`, back to the four-connector branch and install. There `typecheck` hit
   the cache on all 6 tasks and the registry still had five; `check-deps` failed with
   "connectors.generated.ts: importa @mixto/connector-… sin declararlo", and repeating `typecheck` did
   not fix it. This ADR's claim ("it cannot be left stale or depend on a manual step") was not met. What
   turbo caches from `build` (`.next`) does match its inputs: what was stale was the file on disk, which
   `pnpm lint`, the editor and a manually run test read. _Fix:_ `apps/web` has a `conectores` script and
   `apps/web/turbo.json` a `conectores` task **without cache** on which `build`, test and `typecheck`
   depend: turbo always runs it, before them, even on cache hits. With the fix, the same round trip
   leaves the registry with four. The scripts still generate it on their own, for whoever does not go
   through turbo (the server mode image, serverless, `pnpm --filter`).
2. **Turbo did not see the repo packages a connector uses.** The app's inputs named only
   `packages/connector-*`. A connector may use a repo package the app does not declare, and that code
   reaches the app through the connector. Reproduced: with a connector that depends on such a package,
   editing that package did not change the hash of the app's `build`. Today no connector does (they use
   `connectors`, `core` and `query`, which the app declares), and nothing that reaches main or an
   installation uses turbo's cache (the local control runs without it, `ci.yml` does not save it and the
   image builds with `pnpm --filter`): the worst case was a stale result in a developer's copy. It
   counts as serious because it was an unwritten assumption and a robust fix was possible. _Fix:_ the
   inputs are `packages/*/package.json` and `packages/*/src/**`: the code of all the repo's packages.
   The cost is that the app is rebuilt when a package it does not use changes. **What is assumed:** that
   the code a connector (or a package only a connector uses) delivers to the app lives in its `src/`.
   The template leaves it so. If a connector's `src/` imports one of its own files from another folder,
   a change in that file does not move the app's hash and turbo may treat a cached result as valid in a
   developer's copy; no data is lost or damaged, and `turbo run … --force` redoes it. It was not opened
   to the whole folder because named inputs do not respect `.gitignore` (measured: `node_modules`,
   `.turbo` and `dist` get in, and the hash would change on every run). It is in the minor ones.
3. **The generator overwrote the registry in place.** `writeFileSync` empties the file and then fills
   it: whoever reads it at that moment sees it empty. Reproduced with three generators at once on a copy
   without a registry (what `turbo run typecheck test build` does) and a reader polling continuously: 14
   partial reads in 150 rounds. A `tsc` or a test reads only once, so the real window is much smaller,
   but it exists. _Fix:_ `replaceFile` writes to a separate file in the same folder, with a random name,
   and renames it: whoever reads sees the previous registry or the new one, whole. That separate file is
   in `.gitignore`.

The tests: `scripts/turbo-connectors.test.mjs` no longer inspects the text of `turbo.json` (it passed
despite the first two gaps) and now runs `turbo --dry=json` on a copy of the repo's files: it checks
that the three tasks depend on the task without cache and that they keep what the root requires, and
that the hash changes on editing a connector, the rule, the generator, on adding a connector and on
editing a package only a connector uses. `scripts/connectors-installed.test.mjs` checks the atomic
replacement using a second name for the previous file, which has to stay whole.

**What the review measured and holds**

- **The dependency rule requires no less than in main.** `check-deps` fails if the app imports a repo
  package it does not declare, if it imports the template, if another package imports a connector it
  does not declare, if there is a connector the lockfile does not have, if the lockfile contains one
  that no longer exists and if a connector does not have `mixto.factory`. Besides, now it requires that
  the lockfile install for `apps/web` exactly what is declared: a `.pnpmfile.cjs` that adds another repo
  package to the app does not pass either, even with a regenerated lockfile.
- **The code that runs at install time.** `pnpm install --frozen-lockfile` fails with
  `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH` if `.pnpmfile.cjs` changes without the lockfile, and with
  `ERR_PNPM_OUTDATED_LOCKFILE` if the rule changes so that the list differs. `pnpm fetch` works without
  the pnpmfile. `pnpm add` in the app does not write the connectors in its `package.json`.
- **The server mode image.** `pnpm test:server-image` passes (5 of 5). With a fifth invented
  connector, the image carries it without touching anything.
- **The done condition.** `verificacion/crear-conector.test.ts` passes: outside the connector's
  folder only `pnpm-lock.yaml` changes, and the app lists it.
- **What was not loosened.** The template test now measures the files git does not ignore, instead of
  the whole tree: that is what can go into a PR. Its setup deadline went from 280 to 400 s because it
  does more (two full installations, the types and an app test); it takes 20 s on an idle machine.

**What remains open**

- **The image test requires a case per connector, written inside it.** With a fifth connector,
  `pnpm test:server-image` fails on "cubre todos los conectores instalados en la imagen" until someone
  edits `deploy/server/image-connectors.test.mjs`. It does not breach the done condition of task 27,
  which names its own test (task 20's), and today no control run includes the image one. It does breach
  the "truly universal" criterion of boundary F1-2 as soon as another change adds it to the control run:
  that change cannot be closed just by wiring it in. _Proposal:_ have the case travel with the connector
  (its conformance harness already knows how to bring up a fake source and open a connection) and have
  the image test discover them like `pnpm conformance:connectors`.
- **Sensitive routes.** Neither `.pnpmfile.cjs` nor `scripts/connectors-installed.cjs` is listed today
  in `docs/templates/sensitive-routes.txt`, and they should be, together with
  `scripts/generate-connectors.mjs`: the first two run on the machine of whoever installs and during the
  image build, and all three decide which code gets into the app. The lockfile's fingerprint covers only
  the first.
- After switching branches, `pnpm lint` may read a stale registry if `build`, test, `typecheck` or `dev`
  have not run yet: it says so naming the file, and any of them, or
  `pnpm --filter @mixto/web conectores`, fixes it.
- After switching branches, the folder of a connector that no longer exists is left with its
  `node_modules`. The rule skips it, but `check-deps` crashes reading its `package.json` (ENOENT,
  without saying what to do) until someone deletes it. It already happened in main with any package.

## Note of 2026-11-26 (task 9 of F2)

The same pattern now discovers widgets (`packages/widget-*`): `.pnpmfile.cjs` adds them to the
app and `generate-connectors.mjs` also writes their two registries. See ADR 0166.

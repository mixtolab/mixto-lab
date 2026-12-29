# 0094. The code the app takes from a connector always goes through its `src/`

Date: 2026-11-21. Status: accepted, reviewed. Minor 6 of the review of boundary
F1-2. It touches sensitive routes (`scripts/connectors-installed.cjs`) and went through its own
review: five serious findings, all of maintenance. Four were fixed; the fifth
(the app's configuration can divert a connector and is not a sensitive route) **stayed open**,
because it could not be closed from this task's files (today it is closed: those
files are sensitive routes). See "Changes from the review", which also
corrects what this text said and was not so. It also touches `scripts/check-deps.mjs` (it is not in the
list).

## The problem

`docs/templates/sensitive-routes.txt` covers `packages/connector-*/src/`: any change there is
reviewed separately, because that code runs in the app with access to credentials. The rule assumes that
all the code of a connector the app loads lives in `src/`, and nobody enforced it:
`findConnectors` accepted any `exports` pointing to an existing file (for
example `"./lib/index.ts"`), and an `import "../lib/x"` from `src/` also went in. A change in
`lib/` reached the app without being a sensitive route.

## What was decided

1. **The registry requires it** (`scripts/connectors-installed.cjs`, `findConnectors`). All the
   targets of `exports` (string, subpaths, conditions, lists of alternatives, recursive), and those
   of `main`, `module`, `browser`, `types`, `typings` and `imports`, have to be `./src/...`
   without empty segments, `.`, `..`, `node_modules` or wildcards, and the file, already resolved on disk,
   has to stay inside the connector's real `src/` (a symbolic link that leaves is rejected).
   The connector's folder and its `src/` have to be folders of their own, not links, and under `src/`
   there are no links or `node_modules` (the review added it). It fails with an error that names the connector
   and field, or the file. Since `.pnpmfile.cjs` (install) and `generate-connectors.mjs` use it,
   the connector enters neither the app nor the registry.
2. **The imports of `src/` outward, in `scripts/check-deps.mjs`** (rule 4, which already forbade
   leaving the package): in a `@mixto/connector-*`, a relative import from a file of `src/` that
   does not resolve inside `src/` is an error. It is the same pass that already checks the imports of all
   packages and runs in CI; so there is no rule repeated elsewhere. Since the review it holds
   the same for the package the connectors share (`@mixto/source-kit`), and links under
   `src/` are looked at by the registry rule, which `check-deps` calls.

## Why that one and not another

- A lint rule (Biome) knows nothing of the package boundary and is switched off with a comment;
  `check-deps` already walks each file with its package and already has the rule "do not leave the package".
- Checking the imports in the registry (on installing) would require reading and analyzing the whole `src/` with the
  code of `.pnpmfile.cjs`, which runs on the machine of whoever installs and must be short
  (ADR 0049). The registry closes the entrance door (`exports`, the folder and the links, which
  are seen without reading any file); `check-deps` closes the exit one.
- Symbolic links are rejected instead of resolved: with them the written path no longer says
  where the code is, and the rule could be dodged with a `src/x.ts -> ../lib/x.ts`.

## What is assumed, and what happens if it fails

- `check-deps` looks at imports written as a fixed string (`import`, `export … from`, `import()`,
  `require`), with any of the three quotes, with comments in between and with escapes (since
  the review, point 4). It reads them from the text with a pattern, not with a parser. An import built
  at run time (`import(variable)`, `"../" + "lib"`, `new URL("../lib",
  import.meta.url)`, a `require` with another name) is not seen. If it fails, outside code enters
  the app without sensitive-route review, but still cannot go through another `exports` and the
  rest of the rules (network, declared packages) still look at it; no data is lost or corrupted.
  The line that builds it is in `src/`, and that one goes through its review. It is noted as open.
- The files of `imagen/`, `verificacion/` and similar can import from `src/`; the rule goes
  only one way.

## For the tasks that follow

- A new connector is created with `pnpm connector:new` and already complies. What two connectors
  share goes in `packages/source-kit` (ADR 0095), which complies with the same rule, not in a folder
  sibling of `src/` or in another connector. A **new** shared package is not covered by itself:
  it has to be added to `docs/templates/sensitive-routes.txt` and to `SHARED_NAME` in `check-deps`.
- If a `package.json` field that resolves code is added (for example `bin`), add it to
  `ENTRY_FIELDS` in `connectors-installed.cjs`.

## Changes from the review

A review of its own (2026-11-22), in another session and from scratch, with Fable 5.2 and high
effort. **The done condition is met**: with a connector with `"exports": "./lib/index.ts"`,
in a copy of the repo, `pnpm install` ends with 1 with the reason (connector and field), the registry
generation too, and the connector is not left in the generated file; today's connectors, the
template and one created with `pnpm connector:new` still go in.

What did not hold is the sentence of the title. Each path was tested in a copy of the repo, with a
file outside `src/` that carries a mark, and the mark was searched in the already built app
(`next build`). Five serious findings, **all of maintenance**: none loses data or opens
an access of the product; they let code that does not go through a sensitive route reach the app. In all
five, the install, `check-deps` and the build gave green (and `pnpm typecheck` of the package, in the
first four) and the mark stayed in the app. The first four were fixed in the review PR, each with a test that fails without
its fix (checked by removing each fix one at a time). The fifth remains open.

1. **The connector's folder could be a link.** `packages/connector-x` as a symbolic link
   to `otros/x`: the whole connector lives in `otros/x/src/`, and neither the link nor those files match
   any sensitive route. `findConnectors` followed the link and compared `src/` with the already
   resolved folder, so everything matched. _Fix:_ the registry looks at the folder before anything, without
   following links, and rejects it. _Test:_ "un conector cuya carpeta es un enlace a otra carpeta
   del repo no entra".

2. **Wildcards were accepted, and `check-deps` did not cover them.** The code said "a pattern: its
   files are covered by the `check-deps` rule". It is not so: with `"./*": "./src/*"`, the
   app's bundler resolves `@mixto/connector-x/../lib/x.ts` to `lib/x.ts` (the `..` fills the
   wildcard), and `check-deps` does not look at an import by package name. The type compiler does not
   resolve it, and that is silenced with a `@ts-expect-error`. Without the wildcard, the same import does not resolve
   (control done). _Fix:_ a target with `*` is rejected in `exports` and `imports`: each entry
   is written whole. No connector or the template used wildcards. _Test:_ the three cases
   "un conector con un comodín…".

3. **The shared package was left out of the rule.** `packages/source-kit` (task 23, ADR 0095)
   reaches the app inside the connectors, but it is not a connector and nobody looked at its
   `package.json`: changing `"./cells": "./src/cells.ts"` to `"./lib/cells.ts"` takes `lib/` to the
   app without touching a sensitive route. It is the case of another change, one package further. _Fix:_ the rule
   was written only once (`sourceProblems`, in `connectors-installed.cjs`) and `check-deps`
   applies it to the shared package and to the template, which the registry does not look at: the folder is not a
   link, `src/` is its own, there are no links or `node_modules` under it, `exports` exists (without it
   any file of the package can be imported) and no field leaves `src/`. Besides, no
   relative import of its `src/` leaves `src/`, and the package of that name has to live in
   `packages/source-kit`, which is what the sensitive-routes rule looks at (the same as a package
   with a connector name lives in `packages/connector-<id>`). _Tests:_ "el paquete compartido
   cumple la regla de src/…", "…vive en su carpeta…", "al paquete que comparten los conectores le
   vale la regla de src/".

4. **`check-deps` did not see all the PR said it saw.** The PR states that an import from `src/`
   outward and every link under `src/` are errors. Three forms passed green:
   - **Files and folders with a dot.** The walk skips what starts with a dot (it is
     meant for `.next` and `.turbo`), so `src/.interno/puente.ts` with
     `export * from "../../lib/x"` was not read. _Fix:_ inside the `src/` of a connector or of the
     shared package everything is looked at.
   - **`src/node_modules`.** The link search skipped that name. A link
     `src/node_modules -> ../lib` (git does not ignore it: the `node_modules/` rule is for folders) lets
     `import "ayuda"` be written and `lib/ayuda` loaded without a relative path. _Fix:_ under `src/`
     nothing is skipped, and a `node_modules` folder there is an error by itself.
   - **Imports the pattern did not recognize.** `import(/* nota */ "../lib/x")` and
     ``import(`../lib/x`)`` are fixed strings, which is what the PR said it looked at, and did not match
     the pattern. _Fix:_ the pattern accepts comments and zero spaces between the word and the
     string, the three quotes, and reads the escapes (`"\x2e\x2e/lib"`). It was compared with the previous
     pattern on the repo's 735 source files: it does not stop seeing any import. Each segment of the
     pattern matches in only one way: the first version, with 28 consecutive comments, took
     2.4 seconds and doubled with each one more (it would have hung `pnpm lint`); the one that stayed reads
     5,000 in under a millisecond.

   _Tests:_ "en el src/ de un conector se miran también los archivos y carpetas con punto",
   "src/node_modules no entra…", "un import se lee aunque lleve comentarios…" and "leer los imports
   no se cuelga con muchos comentarios seguidos" (it runs separately, with a deadline: it goes red, it does not hang).

5. **Open: the app's configuration also decides what code it takes, and it is not a sensitive
   route.** Reproduced the same as the others: with
   `"paths": { "@mixto/connector-api": ["../../packages/connector-api/lib/index.ts"] }` in
   `apps/web/tsconfig.json`, the generated registry loads `lib/index.ts` instead of `src/index.ts`;
   the mark stays in the app, with the install, `check-deps` and the build green. Two
   files change, and neither matches a sensitive route. An alias in `apps/web/next.config.ts` should
   be able to do the same (not tested). **It was not fixed here**: it is not
   closed from the registry or from `check-deps` (an alias can be written in many ways), and
   the list of sensitive routes is the orchestrator's. _Proposal:_ add `apps/web/tsconfig.json`,
   `tsconfig.base.json` and `apps/web/next.config.ts` to `docs/templates/sensitive-routes.txt`.

   **Note of 27-Dec-2026:** done: the three are in the list of sensitive routes.

**What was added without being a finding** (the review of task 23, ADR 0095, left it for here), each
thing with its test:

- **No connector depends on another, in `check-deps`** (rule 6): a `@mixto/connector-*`, or the
  shared package, that declares a `@mixto/connector-*` in any of the four dependency
  fields is an error `pnpm lint` sees. The test that deletes each connector and installs is still
  in `scripts/independent-connectors.test.mjs`.
- **The network rule (rule 5) also holds for `@mixto/source-kit`**, as ADR 0095
  announced: it runs inside the connectors. Today the package passes it without changes.
- **The guide** says where what two connectors share goes and with what rules, that a connector that
  loads resources brings its test in the app and its walk (like tasks 28 and 23), and the new
  forms the registry rejects.

**Along the way, on the same lines.** The search for links under `src/` moved from `check-deps` to the
registry: before, a link that was not an `exports` target was only seen by the lint, and the image
build (which installs and compiles, without lint) took it. And `src/` has to be called that, exactly: on
a disk that does not distinguish capitals the registry accepted `Src/` (the build failed later, without
saying why, because the bundler does distinguish them).

**What is assumed now, and what happens if it fails.**

- **Imports are read from the text, with a pattern.** The robust way is reading them from the file's tree,
  with a parser. It was not done because there is none that can be called from `scripts/` without adding
  a dependency at the root and changing `pnpm-lock.yaml` (the installed `typescript`, 7.0.2, no longer
  brings the analysis API). It is proposed for an issue. If it fails: what was said above in "What
  is assumed"; no data is lost or corrupted.
- **A connector can declare another package of the repo**, and only part of that code is a sensitive
  route (today all declare `@mixto/core`). It is what already held for the app; it is noted because
  this ADR said that a separate package was covered by itself, and it is not.

**What was looked at and is fine.**

- A target with `%2e%2e` that does not exist on disk passes the registry, but leads to nothing: the
  bundler does not resolve it (the build fails with "Can't resolve") and Node rejects it.
- A `link:` or `file:` dependency to a connector's folder is rejected by `check:supply`
  (exact versions, and `workspace:` only for `@mixto/*`).
- `publishConfig` does not count: the image installs and compiles, it does not package the connectors.
- The messages name the connector and the field, or the file, also in the output of
  `pnpm install`.
- The PR's tests go red without their fix (12 of the registry and 2 of `check-deps`). Broken on
  purpose, one at a time, these do not go red: the fields `browser` and `typings`, and the empty segments, `.`,
  `node_modules` and the backslash (they have no case of their own), and `..` and "does not start with `./src/`" (the
  on-disk check covers them). It goes as minor.

# 0179. The main tree of the gate only receives the tests main can run

Phase and task: Fix

Date: 2026-11-26. Status: accepted, reviewed. Fix. It touches a sensitive path
(`scripts/compuerta/` and its test): it carries its own review. It follows ADRs
[0119](0119-the-test-gate-from-main.md) and [0139](0139-not-being-able-to-look-is-not-green.md).

## What was happening

In phase C the gate runs the new or changed tests of the PR against main's code. For
that it builds tree C: pure main, and on top the whole test side of the PR
(`superponerLadoDePruebas`). Only afterwards, on distributing the files by package, did it decide which
packages do not exist in main (`sinMain`) and did not run them.

But their files were already in tree C. A PR that adds `packages/widget-x` left there
`packages/widget-x/src/*.test.ts` without its `package.json`. The `test` script of `apps/web` first runs
the widget generator (`scripts/connectors-installed.cjs`, `findWidgets`, since task 9),
which sees "a half-built widget" and fails. The whole phase C of `apps/web` fell: "No se pudo mirar qué
pruebas pasan con el código de main", and all the `igual-con-main` declarations of `apps/web` of the
train came out "without use". It happened on train 638-666-672, because of the three widgets of another change.

It was reproduced before fixing, with the new test of `scripts/compuerta.test.mjs` («un widget
nuevo no le rompe la fase C…»): a fake main with an `apps/web` whose previous step is a
generator that rejects a `packages/widget-*` folder without `package.json`, and a PR that adds a widget
and a test of the app. Without the fix it gives red with the same reason as the train ("El paso previo
«node ../../scripts/widgets.cjs» de apps/web falló … packages/widget-nuevo: es un widget a medias").

## Decision

Tree C is main plus the PR tests main can run.

- `paquetesSinMain(archivosMain, archivosPr)` (in `lado-de-pruebas.mjs`) gives the package folders
  (`apps/<x>` and `packages/<x>`) the PR has and of which main does not have a single file. It is computed
  once, from the git lists of the two revisions, before building anything.
- `superponerLadoDePruebas(arbolC, cabeza, paquetesNuevos)` copies and deletes nothing inside those
  folders.
- Phase C uses the same set to say "does not exist in main" and not run them. Before they were
  two calculations; now it is one, so what does not reach the tree and what is not run cannot
  differ.

It is by folder, not by name: it holds the same for a widget, a connector or any new package,
whether it has vitest or not, and even if the PR does not give it a `package.json`. The generator was not touched.

The package folders come from `RAICES_DE_PAQUETES` (`apps`, `packages`), which `paquetesConVitest` and
`grafoDePaquetes` now use too instead of writing the list twice. A test compares it
with `pnpm-workspace.yaml`.

## What is assumed and what happens if it fails

- **That a package is a direct folder of `apps/` or `packages/`.** It is what
  `pnpm-workspace.yaml` says, and the test compares it. If one day another package folder is added without
  changing the gate, that test gives red. If it happened all the same, the tests of a new package in
  that folder would reach tree C again, and a previous step that walks it would give red in C, as
  before this fix: an extra red, never an extra green. (This holds for the list of
  folders; what K1 stops seeing is in "Round 2".)
- **A folder main has, even without `package.json`, counts as main's** (the same as
  before): its tests do go to tree C, and if its `package.json` cannot be read there it is red.

## For the tasks that follow

- The tests of a new package keep running in P and not against main's code, as
  another change says. None of this changes for whoever writes a widget or a connector.
- If another previous step walks folders outside `apps/` and `packages/` (for example `scripts/`), what
  is new in the PR that falls there does reach tree C: those folders exist in main and their tests are
  run against it on purpose.

## Changes from the review

Reviewed by: Opus 5.5, high (26-Nov-2026), on the tip `65967c1`. **One serious maintenance item, not
fixed in the review**, because fixing it properly asks to decide the design (below). It does not change
code: it adds this section and a line in the log. Everything was run inside the turn.

**What holds.**

- Without the guard (`&& !fuera.has(carpetaDePaquete(ruta))` in `arboles.mjs`), two of the three new
  tests give red: the end-to-end one, with the same reason as the train ("El paso previo «node
  ../../scripts/widgets.cjs» de apps/web falló … es un widget a medias"), and that of the overlay.
  With the guard, green. They do not depend on a deadline.
- The calculation of "does not exist in main" of phase C gives the same as before for every package with vitest
  of the PR: before it looked for a file of main starting with `<paquete>/`, now it looks for the folder in
  the set, and the packages of the gate are always `apps/<x>` or `packages/<x>`. Deleting a
  package of main, renaming it, moving its tests to a new one or adding a folder inside one that
  exists is judged the same as before. The tests of a new package are still forced to run in P: that stretch did not change and its test stays green.
- An empty folder is not in git, so main does not have it; one with only `package.json` does; a
  symbolic link or a submodule is a path of two parts and does not count as a folder, the same as
  before.
- The real case: this gate on another change (`f7fb8b7`, which already brings main `e59d405`) runs phase
  C, does not give "No se pudo mirar qué pruebas pasan con el código de main", names the three widgets as
  packages main does not have, and the reasons left are from another change: `scripts/create-widget.test.mjs`
  (fails with the PR code and passes with main's) and its two unused declarations. The biome
  reason the PR cites no longer comes out: another change fixed it afterwards.

**The serious one: rule K1 stops seeing a test that reads something of a new package.** Before, the whole
test side of the PR reached tree C, also the `fixtures/`, `testing/` and `test-*.ts` of a
new package. Now they do not arrive. A new or changed test of a package main does have, which reads
one of those files and does not depend on the PR code, fails in C because the file is not there, and counts
as "fails with main's code". The gate no longer marks it as "also passes with main's
code".

Reproduction (in `scripts/compuerta.test.mjs`, with the fake main): a PR adds
`packages/widget-nuevo` (with `package.json`, `fixtures/datos.json` and a test) and
`packages/uno/src/lee.test.ts`, which reads `../../widget-nuevo/fixtures/datos.json` and checks its
value. With the gate of this branch: "nuevas o cambiadas que también pasan: 0", **GREEN**. Without the
guard (what main does): "Una prueba nueva o cambiada también pasa con el código de main:
packages/uno/src/lee.test.ts", **RED**. A `fixtures/datos.json` put in `packages/uno` still
gives red: the rule depends on where the file lives, not on what the test tests.

It is narrow: it takes a test of an old package that reads, by path, a support file of a
new package. But it is just what widgets 13 to 18 can do (a test of the app that reads
the examples of each widget), and the gate says it nowhere.

It is not fixed with a patch, because the two obvious ways out do not serve:

- Copying those files to tree C again brings back the half-built folder of another change.
- Copying the whole new package (with its `package.json` and its code) makes main's code
  "have" the widget, and then the app tests that do depend on it pass with main: it loosens
  K1 on the other side.

**What is proposed** (whoever builds the task decides):

1. A rule of the gate in C: a new or changed file of the test side of a package
   main has, whose text names the folder of a package of `paquetesSinMain` (`packages/<x>` or
   `../<x>/`), asks for a declaration with its reason, as waits ask for a reason (K2). It would live in
   `scripts/compuerta/index.mjs` (phase C) and its test in `scripts/compuerta.test.mjs`, with the case
   above. It does not see a path built at run time; that has to be said.
2. Or accept the gap and write it in "What is assumed": that no test of a package main
   has reads support files of a new package; if it happens, K1 gives an extra green on that test.
   That sentence is missing today: the section says "an extra red, never an extra green" and that holds only
   for the list of package folders.

## Round 2: the rule for K1 and the node:test figure

Date: 2026-11-26. Built by: Opus 5.5, high. The orchestrator decided it: the way out is the rule (the
first proposal above), not accepting the gap.

**The rule.** In phase C, a new or changed test of a package main has (or of
`scripts/` or `deploy/`) that names something of the test side of a package of `paquetesSinMain` does not
count as "fails with main". It is not run in C and comes out like the others the gate cannot
judge: "No se pudo saber qué pruebas de <archivo> pasan con el código de main: nombra lo del lado
de las pruebas de <paquete>…", declarable per file (`igual-con-main-archivo`) with its reason. The
figure counts it apart ("de N no se pudo saber"). It lives in `scripts/compuerta/paquetes-nuevos.mjs`
and phase C of `index.mjs` calls it.

It is exactly what another change took out of tree C: the test side of a new package. Its
code was never in C, so a test that imports the code of the new widget fails with main
as before, and that is indeed the change: it is not marked.

**Which forms it sees** (in the text of the file, comments included):

- the path from the root: `packages/widget-x/fixtures/a.json`, also inside
  `../../packages/widget-x/…`;
- the relative path from a sibling package: `../widget-x/fixtures/a.json`, `../../widget-x/…`;
- the pieces: the folder name as a piece of a path (`"widget-x"`, `/widget-x/`) in a
  text that also has its root as a piece (`"packages"`, `packages/`) or goes up towards it with a
  text that is only `..` (`".."`, `"../.."`; the second review added it), as in
  `join(raiz, "packages", "widget-x", "fixtures")`, `` `${raiz}/widget-x/` `` or
  `join(aqui, "..", "..", "widget-x", "fixtures")`;
- the same in a helper of the test side that the test imports by relative path
  (`import`, `import()`, `require`, `export … from`), at any depth, with or without extension
  and with `.js` for `.ts`;
- a file of the test side that the PR adds or changes, that names the new package and that
  no test of C reaches by relative path, is marked itself (declarable per file): the
  gate does not know which tests use it. What is under `e2e/` is not marked so: C does not run
  walks, and what only they use does not change what C judges (if a test of C imports it, it is
  followed).

A path with a file is looked at: it counts if it is (or, without extension, can be) a file of the test
side of the new package; a folder, if it has any. A loose piece counts for the whole
package.

**Which forms it does not see** (with them, K1 can again give the extra green the review showed):

- a path built at run time that leaves in the text neither the path nor the two pieces:
  `"widget-" + tipo`, a name that comes from a variable, from the environment or from another data file,
  or walking `packages/` with `readdirSync` or a glob (`packages/widget-*`);
- a helper the test imports by the name of its package (`@mixto/algo/testing`) or by an
  alias of the configuration, instead of by relative path. If that helper is new or changed and
  names the new package, it is marked itself (above); if it did not change, it is main's and cannot name
  what main does not have;
- the name of the new package (`@fx/widget-x/testing`): it is resolved through `node_modules`, which in C is
  main's, so it could never be resolved there; it is not part of what another change took out.

**What is assumed and what happens if it fails.** That a test that reads something of the tests of a new package
names it in one of the forms above. If it builds it another way, that test fails in C and counts as
distinguishing the change: an extra green in K1, that of the review, in that single test. Nothing is lost or
corrupted. The other way round, naming a new package without reading its test side (in a comment,
for example) asks for an extra declaration: an extra red, which is declared.

**The minor item K14: the figure of a node:test file that does not load.** node leaves a single failure with the
file name instead of its tests, and the figure said "1 prueba, 1 por una aserción". Now those
of node:test are counted by what ran in P (where the file does load), and a file of which in
C none of the tests that ran in P ran counts all as "su archivo no carga".

**Tests** (`scripts/compuerta.test.mjs`):

- «una prueba de un paquete de main que lee lo de prueba de un paquete nuevo pide su razón»: the
  reproduction of the review, plus an imported helper, a node:test one by pieces, a loose
  support file and one that imports the widget code (which is not marked). With the gate from before the
  round (`git show 4745e1b:scripts/compuerta/index.mjs`) it gives **GREEN**, "fallan 5 (2 …, 3 por una
  aserción)"; with the rule, red with the four reasons, and green with the four declarations.
- «un archivo de node:test que no carga con el código de main cuenta sus pruebas, no una»: with the
  gate of before, "1 pruebas …; fallan 1 (0 …, 1 por una aserción)"; with the fix, "3 pruebas
  …; fallan 3 (3 porque su archivo no carga …)".
- «qué formas de nombrar…» and «una prueba llega a lo de un paquete nuevo por los ayudantes…»: the
  forms it sees and those it does not, and the walk of imports with a cycle.

The command of the first two, with and without the fix:
`node --test --test-name-pattern='lee lo de prueba de un paquete nuevo|no carga con el código de main cuenta' scripts/compuerta.test.mjs`.

**Another change.** No file of the test side that another change changes outside its three widgets
names those widgets
(`git diff --name-only origin/main...origin/claude/f2-t12` and `git grep` of their names in those
files): the rule changes nothing for it.

## Changes from the review (round 2)

Reviewed by: Opus 5.5, high (27-Nov-2026), on the tip `ed15b5b`. Only round 2. Everything was run
inside the turn.

**What holds.**

- The reproduction of the first review, with the gate from before the round, gives GREEN; with the
  rule, red with its reason and green with the per-file declaration.
- The forms the ADR says it does not see do not open a common gap: a `readdirSync` or a glob over
  `packages/` does not find the new package in main's tree, so the test does not fail because
  a file is missing (it runs over main's packages); and a helper by the name of its package
  (`@mixto/connector-x/testing`, the common use of the app) was never resolved in C, because C installs
  with main's `pnpm-lock.yaml`.
- K14: a file of several tests that does not load in C counts all as "su archivo no carga", and the
  total figure matches the sum.

**The serious one (of maintenance): the rule did not see going up with `..` pieces.** A test of
`packages/uno` that reads `join(import.meta.dirname, "..", "..", "widget-nuevo", "fixtures",
"datos.json")` does not name `packages`, and the pieces rule asked for the root as a piece. With the tip
`ed15b5b`: "fallan 2 (1 …, 1 por una aserción); de 0 no se pudo saber", **GREEN**: the same extra
green of the first review. It is not a rare form: `join(aqui, "..", "..", …)` is in five
test files of `apps/web` (for example `apps/web/src/deploy-config.test.ts:12`).

**Fix.** In `nombraPaqueteNuevo`, the root as a piece can also be a text that is only
`..` (`".."`, `"../.."`). A relative import (`"../algo"`) is not only `..` and does not count. New
end-to-end test («una prueba que sube con piezas «..»…»): GREEN with the rule of `ed15b5b`,
red with the fix and green with the declaration; and three more cases in «qué formas de nombrar…» (red
without the fix). Cost: a file with a `".."` and the name of the new folder as a piece
(`"widget-x"`) asks for a declaration although it reads nothing, the same as already happened with `"packages"`.

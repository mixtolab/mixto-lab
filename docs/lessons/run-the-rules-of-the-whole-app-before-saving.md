# Run the rules of the whole app before saving a stage

Date: 2026-12-31

**What happened.** Three stages of the work on the data were saved with their own tests passing, and with
four faults that other tests see: a route that was not in the list of permissions, a comparison written so
that the rule of the texts read it as a text, a list of names joined outside the common function, and the
reference pictures of the components, which show the menu and still had the old one.

It happened again the same day: a chart was saved with a size of its own, which the rule of the pieces does
not let through. That rule reads the packages from the app, and the change was in a package.

And a third time: three new routes were saved without being in the list of permissions, although this
lesson had been followed. The command it gave looked for the tests that go through folders, and the one
of the permissions does it by means of a helper, so it was never in the list.

And a fourth, on 2027-01-01: the three routes that bring a table, and the two modules that read data for
them, went into local commits before this was run. It was run before the stage was closed, and it is what
found them. Writing their tests showed that nobody had checked what a person with limits is told.

And the same day, with the walks: `main` was merged into a branch whose editor opens the look of a piece from
a button, and three walks came with it that waited for it to be open. Ten of them failed, and it was another
branch that found it: after the merge only the walks of the change were run.

And then in the pull request itself: the checks went red because the tests of `packages/db` keep the exact list
of tables and the count of migrations, and a new table had been added. Those tests had never been run. The
packages to test were chosen by hand, by looking at where there was code or a test that changed, and what had
changed there was a migration.

And a fifth, on 2027-01-01: the count of what each page is used was shown as finished with the tests of its own
files. Running every test of the packages before the pull request found a route that was not in the list of
permissions, and with it that it answered «done» to a page of another workspace; figures written with styles of
Tailwind instead of those of the theme; and a test that starts from an old database and wrote a member in it with
today's columns.

And a sixth, on 2027-01-02: the new donut went into a local commit with the tests of its package, those of the
editor and its walks in the browser, and without this. It was joined to another branch, and there the rules of
the widgets failed in three things: a color written by hand, sizes as attributes and styles put from the code.
Running the rest found two more: a size of its own and decimals written outside the common function. The rules
of the widgets live in `packages/widgets-kit`, which had not changed, so none of the commands here ran them: the
one of the app looks only in the app, and the one of the packages, only in those that changed.

**Cause.** Only the tests of the folders that had changed were run. The rules that read every file live
elsewhere, so none of them was next to the change.

**Since then.** A new route is born with its line in `permisos.ts` and its recipe, and whatever calls the
engine with its test of a person with limits, in the same commit. And before a stage is saved, the tests
that read the whole app are run besides those of the change, and every `scripts/check-*.mjs`. They are not
remembered: a command finds the ones that go through folders, by themselves or by means of a helper, and
they are run from `apps/web`, also when only a package changed. The one of the permissions needs a database
and takes a few minutes; the others, seconds:

```sh
pnpm exec vitest run $(node ../../scripts/whole-app-tests.mjs)
```

The rules of a package that read the others, like those every widget follows, are run with the same command:

```sh
node scripts/whole-app-tests.mjs --packages
```

The packages to test are not chosen by hand either. Before opening a pull request, every test of each one that
changed is run, whatever the file that changed in it:

```sh
pnpm exec turbo run test --filter='[origin/main]'
```

After merging `main`, the walks that came with it are run too, with the merge in `HEAD`:

```sh
pnpm exec playwright test $(git diff --name-only --relative HEAD^1 HEAD -- 'e2e/*.spec.ts')
```

A change to the menu or to the frame runs every walk, built with
`MIXTO_BUILD_TEST_WIDGETS=1` as the checks do. If a long run has failures, each one is read for its reason: with
the computer busy most were waits that ran out, and one was not.

**Guarded by.** `scripts/whole-app-tests.test.mjs`, that fails if the command misses one of them,
`packages/widgets-kit/src/rules.test.ts`, that fails with a widget that does not follow the rules,
`packages/db/src/schema.test.ts`, that fails with a table nobody listed,
`apps/web/src/app/api/permisos.test.ts`, `apps/web/src/ui-rules.test.ts`,
`apps/web/src/lib/theme-tailwind.test.ts`,
`scripts/check-format.mjs` and `apps/web/e2e/componentes.spec.ts`.

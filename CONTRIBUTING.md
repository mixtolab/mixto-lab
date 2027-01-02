# How to contribute

Thank you for wanting to contribute to Mixto Lab. The project is under construction and all work
goes through pull requests.

## Set up your environment

- Node.js 24 (see `.nvmrc`), pnpm 10 (`corepack enable`) and Postgres 16 or later.
- `pnpm install`
- Tests that use a database read `TEST_DATABASE_URL`, for example
  `postgres://postgres:postgres@localhost:5432/postgres`.
- Docker running: without it, the tests of the test gate (`scripts/compuerta*.test.mjs`) fail.

## Before you open a pull request

These commands have to pass:

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm check:agnostic
```

If the PR changes or deletes a test that exists on `main`, the CI test gate asks you to declare it
([ADR 0119](docs/adr/0119-the-test-gate-from-main.md)). Its message includes the exact
line to paste into the PR description, inside a `compuerta` block; you only write the reason.
More than three tests of one file are declared together, with the line of the whole file. CI reads the
description as it was at the last push: correct it first, then push.

It also asks to declare a new or changed test that passes with the code of `main`, since it proves
nothing of the change. Commit, and see both before you open the pull request:

```sh
git fetch origin
pnpm check:against-main
```

It looks both ways: your new or changed test files with the code of `main`, and with your code the
tests `main` has in the files you changed or removed (all those of a package, when you change what
its tests use). It says each one with the line to paste, and what it could not check. It runs on
temporary copies of its own. It is those two parts of the gate and not the rest: it says at the end
what it does not look at, such as the tests that disappear (`quita`). Set `TEST_DATABASE_URL` and
`TEST_REDIS_URL`, or it cannot tell for the tests that need them. With the description in a file,
`--body <file>` leaves out what it already declares. For a pull request on top of another, give the
branch below: `pnpm check:against-main origin/<branch>`.

If it finishes, starts or changes the order of something in the [roadmap](docs/roadmap.md), update it in the same pull request.

## How a pull request enters main

Through the merge queue ([ADR 0356](docs/adr/0356-pull-requests-enter-main-through-a-merge-queue.md)).
When its checks are green, press **Merge when ready** on the pull request. The queue tests it on the
`main` it is going to enter, so do not bring `main` into your branch only because `main` moved.

`gh pr merge` does not work here: it asks for auto-merge, which the repository does not allow. From the
command line:

```sh
gh api graphql -f id="$(gh pr view <number> --json id --jq .id)" \
  -f query='mutation($id:ID!){enqueuePullRequest(input:{pullRequestId:$id}){mergeQueueEntry{position}}}'
```

If it conflicts with `main`, do not merge `main` into it: the queue merges by rebase and cannot replay a
merge that solved conflicts. Without rebasing or force-pushing what you already pushed, start a new
branch from `main`, bring your commits with `git cherry-pick`, solve the conflicts there and open a new
pull request. GitHub does not take in more than 100 commits at once either: join the ones that go together, or send
them in several pull requests. Each pull request checks both, and `node scripts/check-replay.mjs origin/main HEAD`
says it before you push.

## Issues, milestones and the board

Each thing to fix or to build is an [issue](https://github.com/mixtolab/mixto-lab/issues).

- **Labels.** What it is, `bug` or `enhancement`, and where it is, with an `area:` label. Add `accessibility` when it is
  a barrier for people with disabilities.
- **Milestones.** There is one for each goal in [the order of the roadmap](docs/roadmap.md#next-in-this-order). An
  issue goes in one only if that goal needs it; an issue without one is not in the order, and that is fine. Milestones
  have no due dates and [are not versions](docs/roadmap.md#versions-and-100).
- **Partly done.** One comment of the issue starts with **Where this stands**. Whoever moves the issue forward edits
  that comment instead of adding another. If you cannot edit it, `Part of #<number>` in your pull request is enough.
- **Split issues.** A pull request names the piece it works on, not the issue that was closed when it was split.

The maintainers decide these, also when an agent works with their account and could do it: closing an issue by hand,
splitting one, creating, renaming or deleting a milestone, due dates and assignees. `Closes #<number>` in a pull
request needs nothing else: merging it closes the issue.

### The board

The maintainers keep a [board in GitHub Projects](https://github.com/orgs/mixtolab/projects/1), which is private. A new
issue enters it by itself and a closed one moves to _Done_. The rest is set by hand:

- **Status.** _In Progress_ while somebody is working on the issue, _Todo_ while nobody is.
- **Prioridad** (priority), on every open issue. The pieces of a split issue take its priority.

| Prioridad | When                                                             |
| --------- | ---------------------------------------------------------------- |
| 1 Urgente | Information is lost, a figure is wrong or the app cannot be used |
| 2 Alta    | Something in common use fails, or it is part of the current goal |
| 3 Media   | It annoys or limits, but one can go on                           |
| 4 Baja    | A rare case, or an improvement that can wait                     |

With the GitHub CLI and its `project` scope (`gh auth refresh -s project`):

```sh
gh project item-list 1 --owner mixtolab --limit 300 --format json  # what is on it, with the id of each item
gh project field-list 1 --owner mixtolab --format json             # the ids of the fields and of their values
gh project view 1 --owner mixtolab --format json                   # the id of the board
gh project item-edit --project-id <board> --id <item> --field-id <field> --single-select-option-id <value>
```

## Reference screenshots

Components are compared against screenshots, with one set per system: `*-darwin.png` (macOS) and
`*-linux.png`, the one CI compares. If you change how a component looks, or add one, retake the
Linux set from any machine with Docker and the end-to-end tests' Postgres
(`FLOWS_ADMIN_DATABASE_URL`):

```sh
pnpm capturas:linux
```

It builds the app, renders in a pinned Playwright image, the same one CI uses, and rewrites only the
Linux screenshots that changed or are missing. Look at every difference before you commit it.
Running the end-to-end tests on a Mac without that command leaves the Linux ones untouched.

## Code rules

- Strict TypeScript. No `any`, and no `!` to silence the compiler.
- `core` imports nothing from the repo, and nothing imports `apps/web`. Each package declares in its
  `package.json` the repo packages it uses.
- No product file names a platform or a customer, or hard-codes a time zone, currency or country for
  writing numbers and dates: all of that is configuration.
- No visible text is written inside a component: it goes through the language keys (es, en).
- Colors come from the saved theme.
- Every saved document carries its schema version. Changing a schema requires its conversion, with a
  test.
- A migration that is already on `main` is never edited, deleted or renamed: the change goes in a
  new migration.
- Test data is always made up.
- Do not copy code, design, text or names from other products.
- A regular expression takes time in proportion to its text: no two ways of reading one character,
  no two runs of the same characters side by side, and no run before `$` unless the start is fixed.
  A length cap in a schema does not stop the expression from running on a longer text
  ([ADR 0334](docs/adr/0334-an-expression-takes-time-in-proportion-to-its-text.md)).

## Language

Write in English: code, comments, test names, decisions, documentation, commit messages and pull
requests. Much of the existing code and most of the decisions are still in Spanish. When you edit a
file whose comments are in Spanish, you can write yours in English; please do not translate the rest
of the file in the same pull request, so that the review shows only your change ([ADR
0290](docs/adr/0290-public-text-is-written-in-english.md)).

## Which email your commits carry

Anyone can see the name and email of every commit. If git on your machine uses an email you do not
want to publish, choose another one just for this clone:

```sh
node scripts/install-authorship-guard.mjs --nombre "<your name>" --correo <your email>
```

The hidden email that GitHub gives you in Settings > Emails works. The script also installs a
safeguard: `git push` stops if any commit the destination does not have yet carries another email
([ADR 0277](docs/adr/0277-no-commit-goes-out-with-the-wrong-email.md)). It does not change git's
global configuration.

## Decisions

Each technical decision goes in one new file, `docs/adr/NNNN-topic.md`, and nowhere else: there is no
index to edit. [How it starts and what is checked](docs/adr/README.md). A new connector starts from
[the guide](docs/connectors/guide.md).

## Mistakes

What went wrong and what is done since is in [`docs/lessons/`](docs/lessons/README.md), one file per
mistake. Read the list before you start (`node scripts/check-lessons.mjs --list`). A pull request that
fixes something that should not have failed brings its lesson, with the test that guards it.

## License

Your contributions are licensed under [Apache 2.0](LICENSE), as its section 5 states.

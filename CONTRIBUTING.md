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

If it finishes, starts or changes the order of something in the [roadmap](docs/roadmap.md), update it in the same pull request.

## Run the test gate before you push

Before you open a pull request, or push test changes to one, run the gate on your machine, taken
from `main` as CI does. Write the description in a file, commit, and run from the root:

```sh
git fetch origin && git merge origin/main
git show origin/main:scripts/compuerta/lanzador.sh | sh -s -- . origin/main --cuerpo <description file>
```

The pull request is born with its `compuerta` block complete and with no declaration left over. It
needs the services of `.github/test-services.yaml` running and their variables set, as in
`.github/workflows/ci.yml`. Today it runs every test of the repository.

A test of `main` that fails with your code is first a possible bug. Declare it only if the change of
behavior is on purpose, with the true reason.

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

Each technical decision goes in a short document in `docs/adr`, with its row in [the
index](docs/adr/README.md). A new connector starts from [the guide](docs/connectors/guide.md).

## License

Your contributions are licensed under [Apache 2.0](LICENSE), as its section 5 states.

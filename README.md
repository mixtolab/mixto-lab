<h1 align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.webp">
  <img src="docs/images/hero-light.webp" alt="Mixto Lab. The BI platform you actually own.">
</picture>
</h1>

<p align="center">
  <a href="#try-it"><b>Try it</b></a> ·
  <a href="docs/installation.md">Installation guide</a> ·
  <a href="docs/connectors/guide.md">Write a connector</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

Mixto Lab is an open source BI platform that runs on your own servers. There is no account to open with
us and no copy of your data on our side.

## Connect what you already have

PostgreSQL, MySQL, MariaDB, SQL Server, MongoDB, BigQuery, online spreadsheets, JSON web services, and
CSV, Excel or JSON files.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/connect-dark.webp">
  <img src="docs/images/connect-light.webp" alt="Choosing what to connect to: databases, a cloud warehouse, files, spreadsheets and web services">
</picture>
</p>

## Define each metric once

Sales, margin or average order live in a model, with a formula when a sum is not enough. Every page that
uses them computes them the same way.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/metrics-dark.webp">
  <img src="docs/images/metrics-light.webp" alt="A model with its shared metrics: sales, margin, orders, margin rate and average order">
</picture>
</p>

## Publish pages people come back to

More than twenty widgets, drafts, a preview, and earlier versions to go back to. A page is a readable
document: you can also edit it as code.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/publish-dark.webp">
  <img src="docs/images/publish-light.webp" alt="The page editor, with the widget gallery next to the page preview, and the same page on a phone">
</picture>
</p>

## Ready for real work

- **Access.** A role for each person, sign-in with your identity provider, and sensitive or hidden columns.
- **Accountability.** An audit log of who changed what, and secrets encrypted with a key only you hold.
- **Performance.** Caching, saved copies, long queries in the background and limits for each connection.
- **Operation.** One command installs it with HTTPS, two instances and a daily backup. It also runs
  serverless.

## Try it

You need Docker with 4 GB of memory, to build the image.

```sh
git clone https://github.com/mixtolab/mixto-lab.git
cd mixto-lab/deploy/server
TLS_MODE=internal HTTP_PORT=8080 HTTPS_PORT=8443 ./install.sh localhost
```

Open `https://localhost:8443/setup`, create your account and connect your first source. The browser
warns about the certificate, because on a trial the installation issues its own. For a real server,
follow the [server guide](docs/deployment/server.md) or the [serverless
guide](docs/deployment/serverless.md).

When you are done, `docker compose down -v` in that same folder stops the trial and removes its database
and files. Then delete the `backups` folder and the `.env` file, which holds the secrets of the trial.

## Where it is going

Mixto Lab is under construction and has no published releases yet. Next come **agents** that answer
questions and prepare pages with your permissions, **your own theme** edited from the app, and **alerts**
when a number moves.

The project started in Spanish. The decision records, the code comments and some file names are still in
Spanish while they are being translated.

## Developing

You need Node.js 24 (see `.nvmrc`), pnpm 10 (`corepack enable`) and Postgres 16 or later. The
[contributing guide](CONTRIBUTING.md) explains how to propose a change, and [security](SECURITY.md)
how to report a flaw privately.

<details>
<summary><b>Commands</b></summary>

| Command                             | What it does                                                     |
| ----------------------------------- | ---------------------------------------------------------------- |
| `pnpm install`                      | Installs the dependencies                                        |
| `pnpm lint`                         | Lint, formatting and the dependency rule                         |
| `pnpm typecheck`                    | Type checking in every package                                   |
| `pnpm test`                         | Unit tests                                                       |
| `pnpm --filter @mixto/web test:e2e` | End-to-end tests (needs the built app, Postgres and Playwright)  |
| `pnpm --filter @mixto/web medir`    | Measures the app's timings and sizes                             |
| `pnpm build`                        | Builds the app                                                   |
| `pnpm check:agnostic`               | Agnosticism rule: no product file names a platform or a customer |
| `pnpm connector:new <id>`           | Creates a new connector from the template                        |
| `pnpm conformance:connectors`       | Conformance suite for every connector                            |

</details>

<details>
<summary><b>Structure</b></summary>

```
apps/web/            Next.js app: screens, API routes, session
packages/core/       Contract: schemas, permissions, errors, encryption, configuration
packages/db/         Configuration database schema, migrations, queries
packages/platform/   Adapters (cache, files, tasks, log) and their conformance suites
packages/connectors/ Connector contract, registry and test connectors
packages/widgets/    Widget registry
packages/tools/      Contract for the tools an agent can call, and its suite
packages/agent/      Agent foundation
docs/adr/            One decision per file (index in docs/adr/README.md)
docs/connectors/     Guide to writing a connector (docs/connectors/guide.md)
packages/connector-plantilla/ Template to start a new connector from
docs/installation.md  Installation guide
apps/web/e2e/        End-to-end tests
```

Dependency rule: `core` imports nothing from the repo, and nothing imports `apps/web`.
`scripts/check-deps.mjs` checks it as part of `pnpm lint`.

</details>

## License

Apache 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

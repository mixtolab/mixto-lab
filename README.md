<h1 align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.webp">
  <img src="docs/images/hero-light.webp" alt="Mixto Lab. The BI platform you actually own.">
</picture>
</h1>

<p align="center">
  <a href="#try-it"><b>Try it</b></a> ·
  <a href="https://github.com/mixtolab/mixto-lab/releases/download/desktop-latest/mixto-lab-mac-arm64.dmg"><b>Download for Mac</b></a> ·
  <a href="docs/installation.md">Installation guide</a> ·
  <a href="docs/connectors/guide.md">Write a connector</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

Mixto Lab is an open source BI platform that runs on your own servers. Connect your databases, define
your metrics and publish pages your team can filter, built by hand or by your own AI agent. There is no
account to open with us and no copy of your data on our side.

## Ask your agent for the page

Tell your agent what you want to know. It looks at the data you can see, builds a real page in Mixto
Lab and changes it as you talk. You get a draft to review, not a picture of a chart.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-dark.webp">
  <img src="docs/images/agent-light.webp" alt="A person asks their agent which stores are behind goal. The agent creates a page in Mixto Lab, answers that Hillcrest has been behind every week since July, adds a chart when asked, and the person publishes the page">
</picture>
</p>

- **Your agent, not ours.** Mixto Lab speaks MCP over HTTP, the open protocol agents use to work with
  other tools. It gives them 16 tools to read data and build pages.
- **With your permissions.** An agent sees what the person who authorized it can see. For each connection
  you choose whether it gets rows, only totals or no data at all.
- **It drafts, you publish.** An agent cannot publish. Mixto Lab checks every change before saving it
  and tells the agent what to fix.
- **Off until you turn it on.** An administrator turns agents on for a workspace, creates and revokes
  their keys, sets a daily limit and sees every call they make.

To connect yours, open **Settings → Agents**: you create a key there, and the screen gives you what to
paste into your agent. It has to accept MCP servers over HTTP with a key in a header; signing in from
the agent, without a key, does not exist yet.

## One page answers the next question too

Pick a store and every figure on the page follows. Point at a week to read it. One switch adds the year
before or takes it away.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/filters-dark.webp">
  <img src="docs/images/filters-light.webp" alt="A sales page fills in, a store is picked and every figure follows, the pointer reads the chart week by week, the comparison with the year before is turned off, and the page goes back to the start">
</picture>
</p>

**Share** copies the address of the page with its filters. Whoever opens it signs in and sees only what
their own permissions allow. The star keeps a page in your favorites, one click away in the menu.

## Connect what you already have

PostgreSQL, MySQL, MariaDB, SQL Server, MongoDB, BigQuery, online spreadsheets, JSON web services, and
CSV, Excel or JSON files, uploaded or read from a link.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/connect-dark.webp">
  <img src="docs/images/connect-light.webp" alt="The list of sources you can connect and, in front of it, a query on a connected database with its rows">
</picture>
</p>

Something missing? [Write a connector](docs/connectors/guide.md): there is a template and a suite of
tests to check it with.

## Define each metric once

Sales, margin or average order live in a model, and every page computes them the same way. When a sum is
not enough, write a formula: the editor suggests your metrics as you type and points at what is wrong.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/formula-dark.webp">
  <img src="docs/images/formula-light.webp" alt="Adding a metric called Margin rate: writing the formula margin divided by sales with suggestions, showing it as a percentage and saving it to the list">
</picture>
</p>

## Build it once, read it anywhere

Choose from more than twenty widgets, save drafts, preview, publish, and go back to an earlier version
when you need to. The same page works on a phone, in light and dark. Underneath, a page is a readable
document, so you can also edit it as code.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/publish-dark.webp">
  <img src="docs/images/publish-light.webp" alt="The page editor, with the widget gallery next to the page preview, and the published page on a phone">
</picture>
</p>

## Ready for real work

- **Access.** A role for each person, sign-in with your identity provider, and sensitive or hidden columns.
- **Accountability.** An audit log of who changed what, and secrets encrypted with a key only you hold.
- **Performance.** Caching, saved copies, long queries in the background and limits for each connection.
- **Operation.** One command installs it with HTTPS, two instances and a daily backup. It also runs
  serverless.

## Try it

There are two ways to try it on your own computer: with Docker, or as a desktop app for Mac.

### With Docker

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

### As a desktop app, without Docker

**[Download it for Mac](https://github.com/mixtolab/mixto-lab/releases/download/desktop-latest/mixto-lab-mac-arm64.dmg)**.
It is for Macs with an Apple chip and macOS 13 or later. Open the file, drag Mixto Lab to Applications and
open it from there. The first time, it asks you to create your account, which stays on your computer.

It is a window with a whole Mixto Lab inside: its own database, the server and the scheduled tasks. Everything
runs on your computer, only your computer can reach it, and it stops when you close the window. It is a
preview, signed and checked by Apple, and it updates itself. The [desktop guide](docs/deployment/desktop.md)
says where your data is kept, how it updates and how to build it from the code.

## Where it is going

Mixto Lab is under construction. The only releases so far are those of the desktop app, which is a preview.

- **The analyst is an early version.** It answers questions about the page you are reading, with the
  provider and key you set, and stays hidden until you set one. So far it has only been tested with a
  simulated model, not with a real provider.
- **Agents connect with a key.** Only whoever manages a workspace can create one, for themselves.
  Agents that only connect by signing in on a web page cannot connect yet.
- **Later** come your own theme edited from the app, and alerts when a number moves.

The [roadmap](docs/roadmap.md) says what works, what is missing and in which order it comes.

The project started in Spanish. The names of many tests are still in Spanish while they are being
translated.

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
apps/desktop/        Desktop app: the window and the processes it starts
packages/core/       Contract: schemas, permissions, errors, encryption, configuration
packages/db/         Configuration database schema, migrations, queries
packages/platform/   Adapters (cache, files, tasks, log) and their conformance suites
packages/connectors/ Connector contract, registry and test connectors
packages/widgets/    Widget registry
packages/tools/      Contract for the tools an agent can call, and its suite
packages/agent/      Agent foundation
docs/adr/            One decision per file (how in docs/adr/README.md)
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

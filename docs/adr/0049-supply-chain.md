# 0049. Dependency chain in the check (S4)

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed (F1-1 boundary). Fix (line S4 of the internal log and
requirement `DE-01` of `docs/security/checklist.md`). Anything marked as a proposal was not requested by
the plan.

## What was happening

The repository already used `pnpm-lock.yaml` and `pnpm install --frozen-lockfile` in `.github/workflows/ci.yml`
and `deploy/server/Dockerfile`, but the dependency chain had four open gaps (noted in
the internal log, `DE-01`):

1. In the monorepo's `package.json`s, 39 external dependencies used ranges (`^`) and only 6 were
   pinned to an exact version.
2. No step of the check reviewed known flaws in direct or transitive dependencies, and there was
   no policy of threshold, fix deadlines or handling of exceptions with expiry.
3. No step reviewed the licenses of installed dependencies against Mixto Lab's license
   (ADR 0002).
4. There was no generation of a list of components (SBOM) per version.

## Decision

### 1. Pinned versions

Trusting only `pnpm-lock.yaml` is not enough:

- **All external dependencies** of all the monorepo's `package.json`s (root, `apps/*` and
  `packages/*`, in `dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies` and
  `overrides`) must declare an **exact SemVer version** (without `^`, `~`, `*`, `latest`, ranges or
  unpinned URLs). Only the internal `@mixto/*` references use `workspace:*`.
- `packageManager` in the root `package.json` has an exact version (`pnpm@10.28.0`).
- **Proposal:** `.npmrc` sets `save-exact=true` so that `pnpm add` writes exact versions by
  default.
- `pnpm-lock.yaml` is kept as the truth of the whole tree (direct and transitive, with SHA-512
  integrity hashes) and `--frozen-lockfile` in the check and in `deploy/server/Dockerfile`.
- `pnpm check:supply` (and the script tests) check this rule on each change and fail if
  any range appears.

### 2. Known flaws: threshold, deadlines, exceptions and behavior without network

The command `pnpm check:supply` (`scripts/check-supply.mjs`) runs `pnpm audit --json`, which covers
all the monorepo's direct and transitive dependencies.

- **Blocking threshold:** **high (`high`) and critical (`critical`)**, plus any unknown severity (fail
  closed). The threshold comes from the risk policy —avoiding blocks from advisories on development
  tools with no production impact— and is not raised just so that `main` passes.
- **Maximum fix deadlines by severity:**

| Severity              | Effect on the check | Fix deadline | Maximum temporary exception                                         |
| --------------------- | ------------------- | ------------ | ------------------------------------------------------------------- |
| Critical (`critical`) | Blocks the change   | 48 hours     | 7 days (only if there is no patch or the code is not reachable)     |
| High (`high`)         | Blocks the change   | 7 days       | 14 days                                                             |
| Moderate (`moderate`) | Warns in the output | 30 days      | Does not block; followed in an issue if it depends on a third party |
| Low (`low`)           | Informative         | 90 days      | Fixed in planned upgrades                                           |

- **Exceptions in the repository:** they live in `scripts/supply-exceptions.json` (**proposal:**
  a document with `schemaVersion: 1` and strict validation). Each flaw exception requires `id`
  (`GHSA-...`, `CVE-...` or identifier of the advisory), `package`, `reason` and `expires` (`YYYY-MM-DD`,
  a real calendar date).
  - The exception holds until the `expires` day inclusive (in UTC). From the following day
    (`hoy > expires`), the exception is expired and **fails again**.
  - **Proposal:** an expired exception fails even if the advisory has already disappeared, to prevent
    dead exceptions staying in the repository.
- **Network dependency (fail closed):** `pnpm audit --json` needs access to the npm registry. If
  the network is missing, there is a DNS outage, a timeout or a registry error, `pnpm check:supply` **fails**
  with an explicit message saying that the flaws database could not be queried and that **that does not
  mean there are no flaws**. It never returns green without a valid response from the registry.

### 3. Allowed licenses and exceptions

According to ADR 0002, the code is published under Apache 2.0. Dependency licenses must be
compatible with it without introducing strong copyleft obligations.

- **List of licenses allowed without exception:** `MIT`, `MIT-0`, `Apache-2.0`, `BSD-2-Clause`,
  `BSD-3-Clause`, `0BSD`, `ISC`, `Unlicense`, `CC0-1.0`, `BlueOak-1.0.0` and `Zlib`.
- **Proposal:** `scripts/check-supply.mjs` includes its own evaluator of SPDX expressions (without
  third-party libraries) with standard precedence (`WITH` > `AND` > `OR` and parentheses). For example,
  `MIT OR Apache-2.0` and `MIT OR GPL-3.0-only` pass because we can choose `MIT`; `Apache-2.0 AND MIT`
  passes because both are allowed; `MIT AND GPL-3.0-only`, `Unknown`, `UNLICENSED`, `SEE LICENSE IN ...`
  or any unknown or malformed license **fail**.
- **License exceptions:** in `scripts/supply-exceptions.json`, each entry declares `package` (exact name
  or specific prefix ending in `-*`, never `*` or `@ambito/*`), exact `license` and `reason` (plus
  optional `version` and `expires`; if it has `expires` and that date passes, it fails). If a package
  changes license, it stops matching and fails again.
- **Exceptions in force in `main`:**
  1. `@img/sharp-libvips-*` (`LGPL-3.0-or-later`): precompiled native library linked
     dynamically by `sharp` (a dependency of `next`), without modifications of ours. It is kept
     outside the general list and reviewed in the legal task L3 and in F6 to ensure the license
     notice and dynamic linking in the image.
  2. `lightningcss` and `lightningcss-*` (`MPL-2.0`): weak per-file copyleft used unmodified
     only in compilation and tests (via `@tailwindcss/postcss` and `vite`), it is not distributed on the
     server.
  3. `caniuse-lite` (`CC-BY-4.0`): browser support data table brought by `next`; it is not
     copyleft code, it only requires keeping attribution.

### 4. List of components per version (SBOM)

- **Format:** **CycloneDX 1.5 in JSON**, chosen for its adoption in application security,
  native support of `purl`, `SHA-512` hashes, SPDX license expressions and dependency graph.
- **Without third-party tools:** `pnpm sbom` (`scripts/sbom.mjs`) reads directly
  `pnpm-lock.yaml` (sections `importers`, `packages` and `snapshots`) and crosses the licenses and
  metadata of the installed packages (`pnpm licenses list --json`, completely offline).
  No new dependency is added to the chain.
- **Coverage:** it includes each package resolved in `pnpm-lock.yaml` with name, version, `purl`,
  `SHA-512` hash of the lockfile, origin reference (`distribution` with the URL of the tarball or
  repository), license (for those installed on the platform where it is generated) and the dependency
  graph (`dependencies`).
- **When it is generated and where it stays:**
  - **In the server mode image (proposal):** `deploy/server/Dockerfile` runs
    `pnpm sbom --version "${MIXTO_VERSION}" --out /src/sbom.cdx.json` in the build stage (without
    needing the network) and copies the final file to `/app/sbom.cdx.json` inside the runtime image
    (outside the assets served over HTTP).
  - **On publishing a version:** it is generated with `pnpm sbom --version <etiqueta> --out <ruta>` and
    attached next to the published image (in F6/S6 it is signed next to the image).
  - **In development and CI:** `pnpm sbom` writes by default to `dist/sbom.cdx.json` (ignored by
    git), and the `supply` job of `.github/workflows/ci.yml` runs `pnpm check:supply` and
    `pnpm sbom` on each change.

### 5. Integration in CI

`.github/workflows/ci.yml` adds its own job `supply` ("Cadena de dependencias"), which installs
with `pnpm install --frozen-lockfile`, runs `pnpm check:supply` and checks the generation of the SBOM
with `pnpm sbom`.

## What it costs

- `pnpm check:supply` requires a connection to the npm registry to query known flaws. In environments
  without network it fails on purpose (fail closed); the automated tests of `scripts/check-supply.test.mjs`
  and `scripts/sbom.test.mjs` run without network or `node_modules` by passing made-up data to the command.
- `pnpm licenses list --json` inspects only the packages installed on the platform where
  the command runs. CI on Linux (`ubuntu-latest`) and the build of the server mode image
  cover all the packages that reach production; in the SBOM the native binaries of other
  platforms appear listed from the lockfile marked as `mixto:installed = false` and `scope =
  optional` without inventing a license for them.
- Pinning the 45 direct dependencies means updating the version explicitly in `package.json` and
  `pnpm-lock.yaml` on each version upgrade, in exchange for each dependency change being visible in the
  PR.

## For the tasks that follow

- **Local check (`~/.mixto/ci-local.sh`):** add `pnpm check:supply` (and `pnpm sbom`) as its own
  step after merging this PR, while GitHub Actions is still stopped by billing.
- **Moderate advisory `GHSA-67mh-4wv8-2f99` (resolved in ADR 0051 with an `esbuild` `override`):**
  `esbuild@0.18.20` comes in only as a transitive development dependency under `drizzle-kit@0.31.11` (it
  affects only `esbuild`'s development server, which Mixto Lab neither runs nor takes to production). It
  is noted in "What remains open" to upgrade `drizzle-kit` when it leaves `@esbuild-kit/*`, within the
  30-day deadline set for moderate severity.
- **F6 (packaging and S6, signed image):** sign `/app/sbom.cdx.json` together with the image on
  publishing each version and pass `MIXTO_VERSION` from the version tag on building the
  `Dockerfile`.
- **Legal task L3 and F6:** confirm the handling of license notices for `@img/sharp-libvips-*`
  (`LGPL-3.0-or-later`) and `caniuse-lite` (`CC-BY-4.0`) on distributing the image to customers.
- **F1 close (S3, `DE-01`):** when going through `docs/security/checklist.md` again, review the
  exceptions of `scripts/supply-exceptions.json` and check there are no expired ones.

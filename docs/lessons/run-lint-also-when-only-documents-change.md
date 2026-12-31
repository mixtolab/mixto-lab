# Run `pnpm lint` before opening a pull request, also one that only changes documents

Date: 2026-12-31

**What happened.** A pull request that only changed documents went red in "Lint y formato" over the widths of a table,
after the checks of documents had passed on the machine that wrote it.

**Cause.** Biome formats Markdown too. `pnpm lint`, which `CONTRIBUTING.md` asks for before opening, was skipped on the
guess that it only looked at code.

**Since then.** `pnpm lint` runs before opening, whatever changed. The table was formatted with Biome.

**Guarded by.** `.github/workflows/ci.yml`, whose "Lint y formato" job went red with it.

# Instructions for working in this repo

A decision is one new file in `docs/adr/`. Do not add it to any index: [how](docs/adr/README.md).

The rules for contributing are in [CONTRIBUTING.md](CONTRIBUTING.md).

For period comparisons, adding a third observation on the same weekday once changed the earlier
daily matches. Use the declared time unit and rule throughout the plan, including formulas and
source summaries. Never infer either from returned rows. See ADR 0330 and `compare.test.ts`.

A regular preview can hide a gap later in the dataset. Use the whole query for date suggestions
and keep them separate from the saved definition until confirmed. See ADR 0335 and
`query-compare.test.ts`.

Moving a preview into a helper hid the agent caller from the data access checks. Keep each
surface calling `runQuery` with its actor and origin, including optional reviews. Run
`connection-boundary.test.ts` when changing a query entry point.

# 0152. The reference data generator

Phase and task: F2 · 27

Date: 2026-11-25. Status: in main, not reviewed. F2 task 27 (N3). It does not touch sensitive paths.

## Context

Task 23 measures parity with the yardstick over a substantial data set, and the internal log ("Reference
data") asks for a fixed-seed generator of an invented retail company, with a list of complexities, that
loads data into the F1 connector families. F1 left no small version: only the conformance suite's
`tienda` samples (`packages/connectors/src/testing/memory-source.ts`), which belong to the suite and are
not touched.

## Decision

1. **Its own package**, `packages/reference-data` (`@mixto/reference-data`). Its only external
   dependency is `pg`, already in the lockfile. It declares no connector, so deleting a connector folder
   still does not break `pnpm install` (ADR 0081). The test reading the data through connectors lives in
   the app, which carries them, and takes them from its registry.
2. **Determinism.** Randomness is custom integer (FNV-1a and splitmix32). Each part (a channel, a store
   and a day; a product) has its own sequence derived from seed and key: order changes no value and no
   part must be remembered to generate another. `Math.random`, the clock and `Intl` are not used. Money
   is in minor units, as integers.
3. **Nothing tied to the team or product.** Configuration is a document with `schemaVersion`: seed,
   first day, cutoff instant, local time rule, currency decimals and size. The time rule (offset and
   daylight saving start and end, if any) is written out, not a zone name: the zone database changes
   with Node versions, which would change same-seed data.
4. **Data arrival.** Each document carries `cargado_en` and exists only if it arrived by the cutoff.
   Hence the incomplete current hour, late sends and corrections of closed days. A later cutoff returns
   an earlier run's fact rows unchanged plus those that arrived since (tested). Not so for `cargas`, a
   cutoff summary, or for dimensions showing only what has happened (closings, chain and collection
   changes).
5. **Which totals are announced.** The manifest carries each table's rows and SHA-256, and totals "as
   loaded at the cutoff": returns, credit notes and corrections included. Sales have no duplicate rows.
   Traffic does, and announces both figures (`visitsAsLoaded` and `visits`). Sums are of integers; if
   one exceeds exact integers, the run stops.
6. **Bounded memory.** Held: dimensions, a 2,000-row batch per table, totals per key (month, channel,
   brand, chain, year), the loads table (at most 4 sources × 3,660 days) and hours for up to 64 days,
   emptied and recalculated when full.
7. **One destination per family.**
   - `sql`: Postgres. A new schema in one transaction: all or nothing. Never writes into an existing
     schema. Of two loads to the same one, the second waits at `create schema` and fails. Waits are
     bounded: connection (10 s), lock (30 s), statement (30 min server-side; client 10 s later). The
     manifest is kept in the `manifiesto` table.
   - `tabular`: one CSV per table and `manifest.json`, written into a private working folder renamed to
     the requested name at the end. Of two runs to one folder, one wins whole and the other fails and
     deletes its own. A force-killed run leaves its `.…parcial-…` folder.
   - `api`: a read-only, paginated HTTP service under `/v1`, with a token. Serves from memory, capped at
     600,000 rows: if requested tables exceed it, it does not start. Default: traffic, staffing,
     budgets. Listens locally only.

   BigQuery is in the `sql` family with no destination of its own: it needs the real service. Online
   spreadsheets and remote files read the same CSVs once uploaded.
8. **The reference page does not exist yet** (task 23). The done condition is checked against its future
   feed: announced totals vs direct queries on loaded data (`postgres.test.ts`) and vs what the
   Postgres, file and API connectors deliver (`apps/web/src/server/reference-data.test.ts`).

## The complexities, and where each one is checked

Each row of the internal log's table is a named `describe` in
`packages/reference-data/src/complexities.test.ts`.

| Area          | How it is in the data                                                                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sales         | Four channels with their own rules (`canales` table); returns and exchanges with negative lines; credit notes without units; discount per line and per receipt, prorated; instant and local time |
| Time          | Four years; week calendar with 4-5-4 quarters and a 53-week year; Easter and holidays by week of the month; four events with invented names; 23 and 25 hour days                                 |
| Data arrival  | Late sends that arrive between two and seven days later, corrections 2 to 12 days later with the date of the closed day, cutoff at half an hour, a sales day that never arrives                  |
| Stores        | One opening, one closing, one remodeling and two changes of chain with their history; the name is written differently in `trafico`, and chain and brand in `presupuestos`                        |
| Products      | Department, category and subcategory; color and size; history of collections; unclassified; images, some are missing (they are addresses of a reserved domain: there are no files)               |
| Targets       | Amount and units by month, chain and brand                                                                                                                                                       |
| Other sources | Traffic (arrives the next day), staffing (the following Monday), inventory (daily snapshot, the next morning) and the `cargas` table                                                             |
| Permissions   | `usuarios_prueba` and `permisos_prueba` (brand and store, with `*`, and a person with nothing); personal columns are marked in `schema.ts`                                                       |
| Volume        | The `completo` size (below)                                                                                                                                                                      |
| Dirt          | Nulls, repeated traffic sends, repeated customers written differently, codes, sizes and hours as text, texts with quotes, line breaks, tab, formula, tags and other alphabets                    |

**Not loaded.** The `completo` size was fully generated without a destination, but never loaded into a
database or written to files: the test Postgres shares 4 GB with other containers. Tests use `chico` and
smaller.

## Figures

Measured on a Mac with Apple M4 Pro and 24 GB, with Node 24 and the configuration with seed `referencia`, from
2022-11-01, cutoff 2026-11-01T18:30:00Z, two decimals, invented daylight saving and `"size": "completo"`:

```sh
/usr/bin/time -l pnpm --filter @mixto/reference-data generate resumen --config completo.json
```

Without a destination (`resumen`): generates, sums and checksums, no writing or loading.

| What                          | Figure                  |
| ----------------------------- | ----------------------- |
| Sales lines                   | 44,551,446              |
| Sales documents               | 24,889,289              |
| Inventory snapshots           | 20,915,280              |
| Traffic hours and staff hours | 2,099,532 and 2,065,776 |
| Customers                     | 400,000                 |
| Time                          | 144 s                   |
| Maximum resident memory       | 316 MB                  |

## How it is used

```sh
cat > referencia.json <<'JSON'
{"schemaVersion":1,"seed":"referencia","from":"2022-11-01","cutoff":"2026-11-01T18:30:00Z",
 "clock":{"offsetMinutes":60,"daylight":{"offsetMinutes":120,
  "starts":{"month":3,"week":-1,"weekday":6,"hour":2},
  "ends":{"month":10,"week":-1,"weekday":6,"hour":3}}},
 "currencyDecimals":2,"size":"chico"}
JSON
pnpm --filter @mixto/reference-data generate resumen --config referencia.json
pnpm --filter @mixto/reference-data generate csv --config referencia.json --salida datos
REFERENCE_DATA_DATABASE_URL=postgres://… pnpm --filter @mixto/reference-data generate postgres --config referencia.json --esquema referencia
REFERENCE_DATA_API_TOKEN=… pnpm --filter @mixto/reference-data generate api --config referencia.json --puerto 4321
```

Database address and token come via environment variables, not arguments. It is a developer tool: app
installations neither need nor ship it.

To connect it to the app with a read-only account, after loading:

```sql
create role lector login password '…';
grant usage on schema referencia to lector;
grant select on all tables in schema referencia to lector;
```

## Assumptions, and what happens if they fail

- The time rule admits switches between 1 and 4 a.m. and shifts up to 60 minutes. A zone that switches
  at midnight or changed its rule historically cannot be expressed: the configuration is rejected or
  data use one rule. Nothing is lost.
- For the app's hourly grouping to match `hora_local`, the app's zone must follow the same rule.
  `fecha_negocio` and `hora_local` are stored and independent of it.
- The calendar picks the fiscal year-end month so a full 53-week year falls within history. A four-year
  history always has one (tested with 732 starts, 2000 to 2060). A shorter one may not.
- Almost all returns point to an existing sale. The rest belong to the day that never arrived or a send
  not yet in: real sources do that.

## For the tasks that follow

- **Task 23:** load via the `postgres` destination, and compare each page number with
  `manifiesto.contenido->'totals'` and a direct query. The queries of `postgres.test.ts` serve as a
  starting point (sales by chain are joined with `tiendas_cadena` by date range, and by business year
  with `calendario`).
- Large loads (`mediano` up) and their time are to be measured when 23 needs them. If batched `unnest`
  is not enough, the alternative is `copy`, needing a new dependency.
- Inventory is an independent series, not derived from sales. A widget crossing them will need it
  derived.
- Budgets cover only store sales (storeless channels have no chain).
- F6 can publish these data as the product's example.
- `permisos_prueba` names brands by their name and stores by their code, with `*` for all, and the fact
  tables carry `marca_id` and `tienda_id`. To test app permissions with the access contract (ADR 0032),
  the dataset must include name and code columns, and `*` becomes the contract's wildcard.

## Change of trade (26-Dec-2026)

Before publishing the repo, the team decided the invented company should be in home and hardware, to
resemble no known real business. Departments, categories, sizes, the tricky product names and the format
of personal ID numbers change. The `talla` column of `variantes` becomes `medida`. Chains, brands,
stores, quantities and local sales totals are unchanged. Foreign sales in base currency change: the
invented currency `XBB` becomes `XQB` (`XBB` is a real ISO code), and since the code seeds its exchange
rates, the rates and derived values change. Earlier loads must be redone: data are generated, not
stored, so nothing to convert.

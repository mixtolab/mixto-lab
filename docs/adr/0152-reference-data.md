# 0152. The reference data generator

Date: 2026-11-25. Status: in main, not reviewed. F2 task 27 (N3). It does not touch sensitive paths.

## Context

Task 23 measures parity with the yardstick over a serious data set, and the internal log ("Reference data")
asks for a generator with a fixed seed of an invented retail company, with a list of complexities, that loads
the data into the F1 connector families. F1 left no small version: all that existed were the `tienda` samples of
the conformance suite (`packages/connectors/src/testing/memory-source.ts`), which belong to the suite and are
not touched.

## Decision

1. **A package of its own**, `packages/reference-data` (`@mixto/reference-data`). The only outside dependency
   is `pg`, which was already in the lockfile. It declares no connector: with that, deleting a connector's
   folder still does not break `pnpm install` (ADR 0081). The test that reads the data through the connectors
   lives in the app, which is the one that carries them, and takes them from its registry.
2. **Determinism.** The randomness is its own and integer (FNV-1a and splitmix32). Each part (a channel, a
   store and a day; a product) has its own sequence, taken from the seed and from its key: order changes no
   value and there is no need to remember one part to generate another. `Math.random`, the clock and `Intl`
   are not used. Money goes in the minimum unit, as an integer.
3. **Nothing fixed to the team or the product.** The configuration is a document with `schemaVersion`: seed,
   first day, cutoff instant, local time rule, decimals of the currency and size. The time rule (offset and,
   if there is one, when daylight saving starts and ends) is handed in written, not as a zone name: the zone
   database changes with the version of Node, and with it the data of the same seed would change.
4. **Data arrival.** Each document carries `cargado_en` and only exists if it arrived by the cutoff. From
   there come the incomplete current hour, the late sends and the corrections of closed days. A run with a
   later cutoff brings the fact rows of an earlier one without changing any and adds those that arrived after
   (there is a test). It does not hold for `cargas`, which is a summary of the cutoff, or for the dimensions
   that show only what has already happened (closings, changes of chain and collection).
5. **Which total is announced.** The manifest brings rows and SHA-256 of each table, and the totals "as they
   are loaded at the cutoff": returns, credit notes and corrections included. Sales bring no repeated rows.
   Traffic does, and announces both figures (`visitsAsLoaded` and `visits`). The sums are of integers; if one
   goes past exact integers, the run stops.
6. **Bounded memory.** What stays are the dimensions, a batch of 2,000 rows per table, the totals per key
   (month, channel, brand, chain, year), the loads table (at most 4 sources times 3,660 days) and the hours of
   up to 64 days, which when full are emptied and recalculated.
7. **One destination per family.**
   - `sql`: Postgres. A new schema, in a single transaction: either it stays whole or nothing stays. It does
     not write into a schema that already exists. Of two loads to the same one, the second waits at
     `create schema` and fails. These cut the waits: the connection (10 s), a lock (30 s) and each statement
     (30 min, on the server; the client, 10 s later). The manifest stays in the `manifiesto` table.
   - `tabular`: one CSV per table and `manifest.json`. It is written into a work folder of its own that at the
     end takes the asked name. Of two runs to the same folder, one takes it whole and the other fails and
     deletes its own. A run killed by force leaves its `.…parcial-…` folder.
   - `api`: a read-only HTTP service, paged, under `/v1`, with a token. It keeps in memory what it serves, with
     a cap of 600,000 rows: if the requested tables exceed it, it does not start. By default, traffic,
     staffing and budgets. It listens only on this machine.

   BigQuery is of the `sql` family and has no destination of its own: it would need the real service. Online
   spreadsheets and remote files read the same CSVs, once uploaded to their service.
8. **The reference page does not exist yet** (task 23). The done condition is checked against what is going to
   feed it: the announced totals against direct queries on what was loaded (`postgres.test.ts`) and against
   what the Postgres, file and API connectors deliver (`apps/web/src/server/reference-data.test.ts`).

## The complexities, and where each one is checked

Each row of the internal log's table is a `describe` with its name in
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

**What is left unloaded.** The `completo` size was generated whole without a destination, but it was not
loaded into any database or written to files: the tests' Postgres shares 4 GB with other containers. The tests
use `chico` and smaller sizes.

## Figures

Measured on a Mac with Apple M4 Pro and 24 GB, with Node 24 and the configuration with seed `referencia`, from
2022-11-01, cutoff 2026-11-01T18:30:00Z, two decimals, invented daylight saving and `"size": "completo"`:

```sh
/usr/bin/time -l pnpm --filter @mixto/reference-data generate resumen --config completo.json
```

Without a destination (`resumen`): it generates, adds and computes the checksums, without writing or loading.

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

The database address and the token come in through environment variables, not as arguments. It is a tool for
whoever develops: an installation of the app does not need it or carry it.

To connect it to the app with a read-only account, after loading:

```sql
create role lector login password '…';
grant usage on schema referencia to lector;
grant select on all tables in schema referencia to lector;
```

## Assumptions, and what happens if they fail

- The time rule admits changes between 1 and 4 and an advance of up to 60 minutes. A zone that changes at
  midnight or that changed its rule in history cannot be written: the configuration is rejected or the data
  use a single rule. Nothing is lost.
- For an hourly grouping of the app to match `hora_local`, the zone configured in the app has to meet the same
  rule. `fecha_negocio` and `hora_local` come saved and do not depend on that.
- The calendar chooses the month in which the business year ends so that there is a whole 53-week year within
  the history. With a history of four years there always is one (tested with 732 starts, from 2000 to 2060).
  With a shorter one there may not be.
- Almost all returns point to a sale that is there. Those that do not are of the day that never arrived or of
  a send that has not come in yet: that happens in a real source.

## For the tasks that follow

- **Task 23:** load with the `postgres` destination, and compare each number of the page with
  `manifiesto.contenido->'totals'` and with a direct query. The queries of `postgres.test.ts` serve as a
  starting point (sales by chain are joined with `tiendas_cadena` by date range, and by business year with
  `calendario`).
- The large load, from `mediano` upward, and its time, remain to be measured when 23 needs it. If the batch
  load with `unnest` is not enough, the alternative is `copy`, which asks for a new dependency.
- Inventory is a series of its own: it does not come from sales. If a widget crosses the two, it will have to
  be derived.
- The budget covers only sales with a store (channels without a store have no chain).
- F6 can publish these data as the product's example.
- `permisos_prueba` names brands by their name and stores by their code, with `*` for all, and the fact tables
  carry `marca_id` and `tienda_id`. To test the app's permissions with the access contract (ADR 0032), the
  dataset has to bring the columns of the name and the code, and the `*` becomes the contract's wildcard.

## Change of trade (26-Dec-2026)

The team decided, before publishing the repo, that the invented company should be in home and hardware, so
that it does not look like any known real business. The departments, categories, sizes, the difficult product
names and the form of people's document number change. The `talla` column of `variantes` becomes `medida`.
Chains, brands, stores, quantities and local sales totals stay the same. Sales abroad in base currency
change: the invented currency `XBB` becomes `XQB` (`XBB` is a real ISO code) and, since the code goes into the
seed of its exchange rates, those rates and what is computed with them change. Loads made before this change
have to be redone: the data are generated, not saved, so there is nothing to convert.

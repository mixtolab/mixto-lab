# Test data: how each source is simulated

All the data belongs to a made-up home and hardware company. Nothing from any customer
or any real company is used. The generator is in `packages/reference-data` (ADR 0152 and
0219): with the same configuration the same thing always comes out, and it announces the results in advance (rows
per table and totals), so each source can be checked against them.

## What it contains

- Sales, returns, products, customers, stores, employees, daily inventory, traffic,
  staffing and budget, over four years.
- Difficult relationships: names written differently between tables, codes with a prefix, unclassified
  products, stores that change chain, products that change collection, data that arrives
  late, repeated rows, nulls.
- Sales abroad: five branches in other time zones (one with daylight saving reversed and
  one with a half-hour offset), four made-up currencies (with 0, 2 and 3 decimals), an exchange
  rate that varies every day and is missing on weekends, branch codes that are misspelled or do not
  exist, and products that do not match.

| Size       | What for                     | Rows                           |
| ---------- | ---------------------------- | ------------------------------ |
| `chico`    | automated tests              | some 100 thousand sales lines  |
| `mediano`  | measuring speed locally      | 9.7 million rows, 1.3 GB       |
| `completo` | measuring limits, on request | 44 million sales lines or more |

`mediano` was loaded in full into a local Postgres in 132 seconds (26-Dec-2026, a machine in the
cloud). `completo` has been generated with no destination, but has not been loaded yet.

## What is simulated today (sources Mixto Lab can already read)

Each one has an automated test that reads the data with the Mixto Lab connector and compares it with the
announced results. Everything runs locally and costs nothing.

| Source                    | How it is simulated              | What is missing to take it as real                                               |
| ------------------------- | -------------------------------- | -------------------------------------------------------------------------------- |
| Postgres                  | real Postgres                    | Nothing. It holds for Amazon RDS, Aurora and Cloud SQL Postgres, the same engine |
| Uploaded CSV              | generated files                  | Nothing                                                                          |
| Uploaded Excel            | generated `.xlsx` workbooks      | Opening them with Microsoft Excel (they were opened with LibreOffice)            |
| Web API that returns JSON | the generator's service          | Nothing                                                                          |
| File in Amazon S3         | a fake S3 written in the repo    | A test against real S3                                                           |
| File in Google Drive      | a fake Drive written in the repo | A test against real Drive                                                        |
| Google Sheet              | fake Sheets written in the repo  | A test against a real sheet                                                      |

We wrote the three fakes ourselves, reading the public documentation. They check that Mixto Lab
reads well what we believe the service returns, not what it really returns.

The link to a file (the third form of remote file) does not have its own test with this
data; the way of reading is the same.

## What is not simulated

| Source                       | Is there a connector? | How would it be tested?                                                                              | Cost                                                                                                                                         |
| ---------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| BigQuery                     | Yes                   | Only for real in the cloud (see below)                                                               | Zero with the test mode without a card: 10 GiB and 1 TiB of queries a month, tables that expire after 60 days. Paying, US$ 6.25 per TiB read |
| MySQL, MariaDB               | No                    | Official image locally                                                                               | Zero                                                                                                                                         |
| SQL Server                   | No                    | Developer edition locally (development and testing only)                                             | Zero                                                                                                                                         |
| MongoDB                      | Yes                   | Community server locally                                                                             | Zero                                                                                                                                         |
| Amazon DynamoDB              | No                    | DynamoDB local, from Amazon                                                                          | Zero                                                                                                                                         |
| Amazon Redshift              | No                    | There is no official emulator. Redshift Serverless in the cloud                                      | US$ 0.375 per RPU and hour, minimum 4 RPU (US$ 1.50 per hour of use); US$ 300 of credit for 90 days the first time                           |
| Amazon Athena                | No                    | In the cloud. Third-party emulators changed their terms in 2026                                      | US$ 5 per TB read, minimum 10 MB per query: cents with this data                                                                             |
| Spanner, Firestore, Bigtable | No                    | Google's official emulators                                                                          | Zero                                                                                                                                         |
| JSON files                   | No                    | The generator already writes them (one row per line). Today Mixto Lab only reads JSON from a web API | Zero                                                                                                                                         |

For MySQL, SQL Server, MongoDB and company no loading was built: it is done along with their connector,
which is a separate task of the plan.

### BigQuery

Google does not publish an emulator. The most used community one
(`goccy/bigquery-emulator`, version 0.8.1) was tried on 26-Dec-2026: it accepts the tables and the data, but it
crashes (error 500) on the "dry run" of a query. The Mixto Lab connector does that dry run before
each query, so as not to launch anything that is not a read or that goes over the byte cap, so with the
emulator it does not work. The connector's suite keeps using the repo's fake warehouse, which only
understands very simple queries.

To test it for real, a Google project in test mode and a read-only service
account are needed. It has not been verified that test mode is enough for everything the
connector does.

## How to generate and load

```sh
cat > referencia.json <<'JSON'
{"schemaVersion":1,"seed":"referencia","from":"2022-11-01","cutoff":"2026-11-01T18:30:00Z",
 "clock":{"offsetMinutes":60},"currencyDecimals":2,"size":"chico"}
JSON
pnpm --filter @mixto/reference-data generate csv  --config referencia.json --salida datos-csv
pnpm --filter @mixto/reference-data generate xlsx --config referencia.json --salida datos-excel
pnpm --filter @mixto/reference-data generate json --config referencia.json --salida datos-json
REFERENCE_DATA_DATABASE_URL=postgres://… pnpm --filter @mixto/reference-data generate postgres --config referencia.json --esquema referencia
REFERENCE_DATA_API_TOKEN=… pnpm --filter @mixto/reference-data generate api --config referencia.json --puerto 4321 --tablas trafico,presupuestos,pedidos_exterior
```

Each folder carries a `manifest.json` with the expected results. With `--tablas a,b` only those
are written; it is needed with Excel at `mediano` or larger, because one sheet holds little more than a million
rows.

## Sources of the prices (checked on 26-Dec-2026)

- BigQuery: <https://cloud.google.com/bigquery/pricing> and
  <https://docs.cloud.google.com/bigquery/docs/sandbox>
- Redshift: <https://aws.amazon.com/redshift/pricing/>
- Athena: <https://aws.amazon.com/athena/pricing/>
- Google Sheets (no cost, 300 reads per minute and project):
  <https://developers.google.com/workspace/sheets/api/limits>
- DynamoDB local:
  <https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.html>

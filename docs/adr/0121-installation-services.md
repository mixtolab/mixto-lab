# 0121. The installation's services are off limits to connections

Phase and task: F1

Date: 2026-11-23. Status: accepted, reviewed. Fix (N4, boundary F1-5). It touches two sensitive paths:
`packages/connectors/src/network/` and `apps/web/src/server/connector-network.ts`. Anything marked as a
proposal was not requested.

## What was happening

Private networks are open by default (`CONNECTOR_PRIVATE_NETWORKS=allow`, ADR 0025): self-hosters
usually keep their databases on their network. So a connection could target the app's own database, file
store, cache or the app itself. Access needed credentials, but a connection administrator could probe
whether a port answers, try passwords against the app database and, with the API connector, request the
app's routes from inside. ADR 0025 left this under "What it costs", with `deny` as the way out, which
also blocks one's own network's databases.

## Decision

### What is blocked

A list of installation services, built at startup from the configuration (`connectorInstallation`, in
`apps/web/src/server/connector-network.ts`). A destination leading to one is **always** rejected,
whatever `CONNECTOR_PRIVATE_NETWORKS` says:

| Service    | Where it comes from                                                                                      | `CONNECTOR_INSTALLATION_ALLOW` opens it |
| ---------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `database` | `DATABASE_URL`, read by the driver (`readDatabaseTransport`: `?host=`, `PGHOST`, `PGPORT`, socket)       | yes, with `database`                    |
| `files`    | `S3_ENDPOINT` and, with `S3_URL_STYLE=virtual`, `<contenedor>.<servidor>` (`s3RequestHost`, the store's) | yes, with `files`                       |
| `cache`    | `REDIS_URL`                                                                                              | yes, with `cache`                       |
| `app`      | `APP_URL`, with the protocol's port if it does not write it                                              | yes, with `app`                         |
| `listener` | `PORT` (3000 from the factory) on this machine: where the app listens even if `APP_URL` says otherwise   | no                                      |
| `declared` | `CONNECTOR_INSTALLATION_SERVICES`: what no variable names (in the compose, `app,proxy`)                  | no                                      |

Each server is read from the actual connecting code, not a copy of its logic: if the Postgres driver
changes how it merges `?host=` with `PGHOST`, the list follows. A configured `S3_ENDPOINT` or
`REDIS_URL` is included even if the file or cache mode does not use it. An entry without a port blocks
the whole server. An unreadable entry, or a `DATABASE_URL` the driver cannot open, stops startup naming
the variable.

`CONNECTOR_INSTALLATION_ALLOW` is the way out for those deliberately keeping data on the app's server
(commonly: the app's Postgres with another business database). It opens only what it names. The app port
and declared services are never opened: to not block something, do not declare it.

### How a destination is matched against the list (team decision)

When to compare by address lives in a single function, `comparesByAddress`
(`packages/connectors/src/network/installation.ts`):

- **Name-and-port comparison always happens** (added by the review, point 1; the team's decision
  concerns when to compare by address): the written name (or each redirect hop's), normalized
  (`normalizeName`: lowercase, no trailing dot, ASCII if internationalized), against listed names; and
  the destination's addresses against IPs written literally in the configuration. It does not depend on
  DNS answers: a service's name is that service.
- **If any destination address is private, shared or local, resolved address and port are compared
  too.** So another name (`db`, `localhost`, an IP) or another spelling cannot bypass it. Between public
  and private addresses, private wins.
- **If all are public, name only.** One public address hosts many sites (a platform, a managed database,
  cloud file storage): address comparison would block all sharing it. A shared address does not block
  another name.

**This machine is a single destination.** A service listening on all addresses answers on any: if a
listed service is local (a socket, `localhost`, any `127.0.0.0/8` address, `::1`, `0.0.0.0`, `::`, or a
name resolving to it), its port is blocked on `127.0.0.0/8`, `::1` and every interface address, read on
each attempt.

**Listed names are resolved on each attempt**, with the destination's timeout and cancellation. Nothing
is cached: a container coming back with a new address counts from the next attempt. They are only
resolved when address comparison is needed.

**A listed name that does not resolve is not guessed**: the attempt is rejected (`unavailable`) and the
source message says which variable it comes from and the failure code. The name is not in the message,
which is read by whoever tests a connection or runs a query: only the log gets it
(`connector.installation_unresolved`), with variable and code (review, point 2). Accepting the
destination would open the database whenever DNS fails; reusing the last answer would assume nothing
changed.

### The order

Always-blocked ranges (metadata, link-local, unroutable) are rejected without waiting for the list. Then
installation services. Then `CONNECTOR_BLOCKED_NETWORKS` and private networks, as in ADR 0025. An
installation service is rejected with the same error as a forbidden destination (`configuration`, "That
destination is not allowed"), and the message gives the written name and which service it is ("this
installation's database"), never the resolved address.

### Proposals (not requested)

- `listener`: the app's local port, which `APP_URL` does not show behind a proxy.
- Blocking the whole server for a declared entry without a port.
- Logging in `app.start` how many services the list has and what the way out opens.

## What is assumed, and what happens if it fails

- **That a service does not change address between lookup and connection.** It is resolved on each
  attempt, right before connecting. If it changes in that instant, the attempt can reach it with the
  credentials the connection administrator entered. Nothing is lost or corrupted: the same reach as
  before this fix, within milliseconds.
- **That DNS returns all of a service's addresses every time** (added by the review). Destination and
  list are queried separately. If a listed name has several addresses and DNS hands out a different one
  each time, a destination written as one of them, or another name leading to it, can get through when
  the list got another. The service name itself is still rejected by name. Nothing is lost or corrupted:
  pre-fix reach, and it needs the service password. Close it by listing those addresses in
  `CONNECTOR_INSTALLATION_SERVICES`.
- **That a dedicated public database is compared by name.** If the app database has a public IP and a
  connection writes that IP (or another name leading to it), it is reached. It needs the password.
  Another change (ADR 0125) bounds **connection test** attempts, the direct path to guessing it: 30
  drafts per hour and 60 tests per hour per person (1,440 a day), across all their spaces. Creating a
  connection or changing its destination or password counts toward the same caps ([ADR
0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md)). To close it, list the IP in
  `CONNECTOR_INSTALLATION_SERVICES` or `CONNECTOR_BLOCKED_NETWORKS`.
- **That connections use the app's DNS.** If `APP_URL` uses a name resolving only externally (split
  DNS), every attempt to a private network fails with `unavailable` and the variable name. Fix by adding
  `app` to `CONNECTOR_INSTALLATION_ALLOW` (the app stays blocked via `PORT`) or making the name resolve.
  The installation guide says so.
- **That the process sees the machine's interfaces.** In a container, the Docker host's IP is not one of
  its interfaces: a host-published service reached by that IP does not count as this machine. Declare it
  in `CONNECTOR_INSTALLATION_SERVICES`.

## What it costs

- Each attempt to a private network resolves the listed names (in parallel, with the gate's timeout).
  Nothing is resolved for public addresses.
- A listed name failing to resolve leaves the installation without private connections until it
  resolves. Deliberately noisy: message and log name it.
- Those keeping data on the app's Postgres must now say so (`CONNECTOR_INSTALLATION_ALLOW=database`).
  The guide's [Upgrading](../installation.md#upgrading) section warns about it.

## How it is tested

- `packages/connectors/src/network/installation.test.ts`: the task's done condition (database, store
  including virtual style, cache, app and port, declared, by name, by address and after a redirect, with
  private networks open; another private address passes); this machine in every form and via its
  interfaces; name matching for public addresses (a shared address does not block another name,
  capitals, trailing dot, IDN, literal IP, public and private together); a service changing address
  between attempts; a name that does not resolve; the way out; and always-blocked winning. The "review"
  block: a service name with a DNS that rotates or intermittently fails, a service written as `0.0.0.0`
  or `::`, and no rejection revealing a configured server or address.
- `apps/web/src/server/connector-installation.test.ts`: where each service comes from, the database the
  driver opens (`?host=`, `PGPORT`, socket), the way out, startup failure and the log.
- `packages/core/src/config-installation.test.ts`, `installation-services.test.ts`,
  `packages/db/src/transport-port.test.ts` and `packages/platform/src/files/s3-host.test.ts`: variable
  formats, the driver port and the store server.
- The walkthrough `apps/web/e2e/servicios-de-la-instalacion.spec.ts`, against the installation with
  email (full protection): a Postgres connection to the app database, by name and by `127.0.0.1`, and to
  the app itself, fails at the first step with its reason; one saved via the API pointing at the
  database (saving does not touch the network) fails on testing; another port on the same machine passes
  that step. The `FLOWS` and `FLOWS_SERVERLESS` walkthrough installations set
  `CONNECTOR_INSTALLATION_ALLOW=database`, since their sources live in the app's Postgres.

## For the tasks that follow

- Anyone adding an installation service (another file store, your own email service, a queue) adds it to
  `connectorInstallation` with the server the connecting code reads, and names it in
  `InstallationService` and in `INSTALLATION_SERVICE_VARIABLES`. If an installation may want to reach
  it, it also goes in `INSTALLATION_ALLOWABLE`.
- A new connector does nothing: the gate checks the list in `endpoint` and on every `fetch` hop. A
  driver discovering servers itself follows ADR 0025's rule.
- A test or harness building the gate without `installation` has no list: connector tests get that, on
  purpose.
- To change when addresses are also compared, change only `comparesByAddress`. Name comparison always
  happens, in `installationServiceOf` (`guarded-network.ts`), before resolving the list: added by the
  review, not part of the team's decision.

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 23-Nov-2026 (review PR on `claude/arreglo-164`). It did not pass
clean: three serious findings, all phase-level (breaking the approved promise) and all fixed, each with
a test that fails without the fix.

1. **The database name got through with rotating DNS (promise: "by name").** A destination with a
   private address was compared only by address. Destination and list are resolved separately: if DNS
   gave each a different address (a multi-address service handed out one at a time, or a change between
   lookups), they did not match, and the very name in `DATABASE_URL` got through. Now the name is always
   compared, before resolving the list (`installationServiceOf`, in `guarded-network.ts`): a service's
   name is that service, whatever it resolves to, and is rejected with the forbidden-destination error
   even if the list cannot be resolved. What the name cannot close (a literal address, or another name,
   with that DNS) is left under "What is assumed".
2. **The "does not resolve" message revealed the database server (promise: the rejection says no
   more).** It said `<servidor>, from DATABASE_URL, could not be resolved`. That source message is read
   by whoever tests a connection (`connection.manage`) or runs a query and sees the whole connection
   (`query.edit`): with DNS down, any of them saw the database, Redis or declared server. Now it states
   the variable and code, and that the installation log names the server; the name only goes to the log,
   which already recorded it.
3. **A service written as `0.0.0.0` or `::` stayed reachable via `127.0.0.1` (promise: "by address").**
   `postgres://…@0.0.0.0:5432/…` is accepted by the configuration and connected to by the driver: it
   reaches this machine. The list kept it as an ordinary address, which no destination equals (as a
   destination it is always blocked), so `127.0.0.1:5432` and `localhost:5432` got through. Now `hostOf`
   (`installation.ts`) treats it as this machine, like any `127.0.0.0/8` address and its IPv6 forms.

Noted by the review and left unchanged:

- **The rejection names the service** ("this installation's database"), and it stays that way: the
  orchestrator decided so on 23-Nov-2026 when the review asked. The rule: the source message never
  includes a server or address the person did not write; echoing what they wrote is fine, and was part
  of the approved design. Hiding the service barely protects: with private networks open, a rejected
  private destination is already an installation service, and the port says which. That rule now has its
  test ("ningún rechazo le entrega a la persona un servidor ni una dirección de la configuración").
- **Minor findings**, for an issue: no walkthrough exercises the full protection on serverless or in the
  image test (both set the `database` way out); one log warning per attempt and per unresolved name;
  with `deny` or a range list, a private destination the rule would reject anyway waits for the list and
  may answer `unavailable`; the whole list is resolved though only entries on the destination's port
  matter; and row `RS-02` names the residual only for the database, though it holds equally for the app
  and store on public addresses.

## Note (24-Nov-2026): the remote file

The boundary F1-4 review (internal log, serious finding 1) showed that, under this default, a remote
file link (task 22) can read as a table any internal-network service that is not the installation's and
asks for no password, such as a dashboard or file server. Task 22 said "an internal destination is
rejected". The team decided this rule wins: "internal destination" means what the installation's rule
disallows. The plan and ADR 0108 have said so since that day. The test building the gate as the app
does, with default configuration, goes in another change.

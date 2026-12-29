# 0121. The installation's services are out of reach of connections

Date: 2026-11-23. Status: accepted, reviewed. Fix (N4, boundary F1-5). It touches
two sensitive paths: `packages/connectors/src/network/` and `apps/web/src/server/connector-network.ts`.
What is marked as a proposal was not asked for.

## What was happening

Private networks are open from the factory (`CONNECTOR_PRIVATE_NETWORKS=allow`, ADR 0025): whoever
installs for themselves usually has their databases on their network. With that, a connection could point to the app's
own database, its file store, its cache or the app itself. Getting in needed credentials, but
whoever administers connections could know whether a port answers, try passwords against the app's
database and, with the API connector, ask the app for its routes from inside. ADR 0025 left it in
"What it costs" and the way out was `deny`, which also closes one's own network's databases.

## Decision

### What is blocked

A list of the installation's services, built at startup from the configuration
(`connectorInstallation`, in `apps/web/src/server/connector-network.ts`). A destination that leads to
one of them is **always** rejected, whatever `CONNECTOR_PRIVATE_NETWORKS` says:

| Service    | Where it comes from                                                                                      | `CONNECTOR_INSTALLATION_ALLOW` opens it |
| ---------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `database` | `DATABASE_URL`, read by the driver (`readDatabaseTransport`: `?host=`, `PGHOST`, `PGPORT`, socket)       | yes, with `database`                    |
| `files`    | `S3_ENDPOINT` and, with `S3_URL_STYLE=virtual`, `<contenedor>.<servidor>` (`s3RequestHost`, the store's) | yes, with `files`                       |
| `cache`    | `REDIS_URL`                                                                                              | yes, with `cache`                       |
| `app`      | `APP_URL`, with the protocol's port if it does not write it                                              | yes, with `app`                         |
| `listener` | `PORT` (3000 from the factory) on this machine: where the app listens even if `APP_URL` says otherwise   | no                                      |
| `declared` | `CONNECTOR_INSTALLATION_SERVICES`: what no variable names (in the compose, `app,proxy`)                  | no                                      |

Each server is read from whoever connects, not from a copy of its logic: if the Postgres driver
changes how it joins `?host=` with `PGHOST`, the list changes with it. A `S3_ENDPOINT` or a `REDIS_URL`
that is set goes in even if the file or cache mode does not use it. An entry without a port blocks the
whole server. An entry that cannot be read, or a `DATABASE_URL` that the driver cannot open,
stops startup naming the variable.

`CONNECTOR_INSTALLATION_ALLOW` is the way out for whoever has their data on purpose on the same
server as the app (the common case: the app's Postgres with another database of business data).
It opens only what it names. The app's port and what is declared are never opened: whoever does not want
to block something does not declare it.

### How a destination is compared with the list (decision of the team)

When comparison is by address is in a single function, `comparesByAddress`
(`packages/connectors/src/network/installation.ts`):

- **Comparison by name and port is always done** (added by the review, point 1; the decision of the team
  is when to compare by address): the written name (or that of each
  hop of a redirect), in a single form (`normalizeName`: without capitals, without the final
  dot, in ASCII if it is internationalized), against the names of the list; and the addresses of the
  destination against the IPs that the configuration brings written. It does not depend on what DNS answers:
  the name of a service is that service.
- **If some address of the destination is private, shared or of this machine, it is also compared
  by resolved address and port.** So it is not bypassed with another name (`db`, `localhost`, an IP) or
  with another way of writing the address. Between a public address and a private one, the private one
  wins.
- **If all are public, only by name.** Many sites fit on one public address (a
  platform, a managed database, a cloud file store): comparing by address would block
  all of those that share it. A shared name does not block another name.

**This machine is a single destination.** A service that listens on all its addresses answers on
any of them: if a service of the list is of this machine (a socket, `localhost`,
any address of `127.0.0.0/8`, `::1`, `0.0.0.0`, `::`, or a name that resolves to it), its
port is blocked on `127.0.0.0/8`, `::1` and each address of the interfaces, which are read on each
attempt.

**The names of the list are resolved on each attempt**, with the same deadline and the same
cancellation as the destination. Nothing is saved: a container that comes back with another address counts
from the next attempt. They are only resolved when comparison by address is needed.

**A name of the list that does not resolve is not guessed**: the attempt is rejected (`unavailable`) and
the source's message says which variable it comes from and with which code it failed. The name does not go in the
message, which is read by whoever tests a connection or runs a query: it goes only to the log
(`connector.installation_unresolved`), with the variable and the code (review, point 2). Taking the destination
as good would open the database every time DNS fails; taking the last time's answer would assume it
did not change.

### The order

What is always blocked (metadata, link local, what is not routed) is rejected without waiting for
the list. Then the installation's services. Then `CONNECTOR_BLOCKED_NETWORKS` and the
private networks, as in ADR 0025. A service of the installation is rejected with the same error
as a forbidden destination (`configuration`, "That destination is not allowed"), and its message says the
written name and which service it is ("this installation's database"), never the resolved address.

### Proposals (they were not asked for)

- `listener`: the app's port on this machine, which `APP_URL` does not say when there is a
  proxy in front.
- Blocking the whole server when a declared entry carries no port.
- Noting in `app.start` how many services the list has and what the way out opens.

## What is assumed, and what happens if it fails

- **That a service does not change address between the question and the connection.** It is resolved on each
  attempt, right before connecting. If it changes at that instant, that attempt can reach it with
  the credentials that whoever administers the connection has written. Nothing is lost or corrupted:
  it is the same reach there was before this fix, in a window of milliseconds.
- **That DNS delivers all the addresses of a service each time it is asked** (added by
  the review). The destination and the list are asked separately. If a name of the list
  has several addresses and DNS hands out a different one in each answer, a destination written with
  one of those addresses, or with another name that leads to it, can get through when the list
  got another. The service's name is rejected all the same, by name. Nothing is lost or corrupted:
  it is the reach from before this fix, and it needs the service's password. It is closed by writing
  those addresses in `CONNECTOR_INSTALLATION_SERVICES`.
- **That a dedicated public database is compared by name.** If the app's database is on a public
  IP and the connection writes that IP (or another name that leads to it), it is reached. It needs its
  password. Another change (ADR 0125) bounds the attempts **of connection tests**, which are the direct
  path to guessing it: 30 drafts per hour and 60 tests per hour per person (1,440 a day),
  counted across all their workspaces. Creating a connection or changing its destination or its password counts in
  the same caps ([ADR 0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md)).
  Whoever wants to close it writes its IP in `CONNECTOR_INSTALLATION_SERVICES` or in
  `CONNECTOR_BLOCKED_NETWORKS`.
- **That the app's DNS is that of the connections.** If `APP_URL` has a name that only resolves
  outside (split DNS), each attempt towards a private network fails with `unavailable` and the name of
  the variable. It is fixed by putting `app` in `CONNECTOR_INSTALLATION_ALLOW` (the app stays blocked
  by `PORT`) or by making the name resolve. The installation guide says so.
- **That the interfaces the process sees are those of the machine.** In a container, the IP of the
  Docker host is not one of the container's interfaces: a service published on the
  host and reached by that IP does not count as this machine. It is declared in
  `CONNECTOR_INSTALLATION_SERVICES`.

## What it costs

- Each attempt towards a private network resolves the names of the list (in parallel, with the gate's
  deadline). Towards a public address nothing is resolved.
- A name of the list that does not resolve leaves the installation without private connections until
  it resolves. It is noisy on purpose: the message and the log say which one.
- Whoever has their data on the same Postgres as the app now has to say so
  (`CONNECTOR_INSTALLATION_ALLOW=database`). The guide, in [Upgrading](../installation.md#upgrading), warns about it.

## How it is tested

- `packages/connectors/src/network/installation.test.ts`: the task's condition (database,
  store also in virtual style, cache, app and its port, what is declared, by name, by
  address and after a redirect, with private networks open; another private address passes);
  this machine by each form and by its interfaces; by name in the public one (a shared name
  does not block another, capitals, final dot, IDN, the written IP, public and private at once); a
  service that changes address between attempts; a name that does not resolve; the way out; and that what
  is always blocked wins. And the "review" block: a service's name with a
  DNS that hands out or fails now and then, a service written as `0.0.0.0` or `::`, and that no
  rejection delivers a server or an address from the configuration.
- `apps/web/src/server/connector-installation.test.ts`: where each service comes from, the database that
  the driver opens (`?host=`, `PGPORT`, socket), the way out, the stopped startup and the log.
- `packages/core/src/config-installation.test.ts`, `installation-services.test.ts`,
  `packages/db/src/transport-port.test.ts` and `packages/platform/src/files/s3-host.test.ts`: the
  shape of the variables, the driver's port and the store's server.
- The walk `apps/web/e2e/servicios-de-la-instalacion.spec.ts`, against the installation with
  email (the whole protection): a Postgres connection towards the app's database, by its name and
  by `127.0.0.1`, and towards the app itself, fails at the first step with its reason; one saved through the
  API towards the database (saving does not go out to the network) fails when tested; another port of the same machine
  passes that step. The installations of the `FLOWS` and `FLOWS_SERVERLESS` walks carry
  `CONNECTOR_INSTALLATION_ALLOW=database`, because their sources live in the app's Postgres.

## For the tasks that follow

- Whoever adds a service to the installation (another file store, an email service of one's own, a queue)
  adds it to `connectorInstallation` with the server that whoever connects reads, and gives it a name in
  `InstallationService` and in `INSTALLATION_SERVICE_VARIABLES`. If the installation may want to
  reach it, it also goes in `INSTALLATION_ALLOWABLE`.
- A new connector does nothing: the gate checks the list in `endpoint` and on each hop of
  `fetch`. A driver that discovers servers on its own follows the rule of ADR 0025.
- A test or a harness that builds the gate without `installation` has no list: that is what connector
  tests receive, on purpose.
- If the rule of when to also compare by address changes, `comparesByAddress` changes and nothing
  else. By name comparison is always done, in `installationServiceOf` (`guarded-network.ts`), before
  resolving the list: that was put by the review and is not part of the decision of the team.

## Changes from the review

Reviewed by: Fable 5.2, high effort, on 23-Nov-2026 (review PR on `claude/arreglo-164`). It did not
pass without serious ones: three, all three of the phase (they break the approved promise) and all three fixed,
each with a test that fails without the fix.

1. **The database's name got through with a DNS that hands out (promise: "by name").** A destination with
   a private address was compared only by address. The destination and the list are asked
   separately: if DNS answers one address to one and another to the other (a service with several
   addresses handed out one at a time, or a change between the two questions), they do not match, and the same
   name that `DATABASE_URL` brings got through. Now the name is always compared, before resolving the
   list (`installationServiceOf`, in `guarded-network.ts`): the name of a service is that
   service, whatever it resolves to, and it is rejected with the forbidden destination error even if the
   list cannot be resolved. What the name cannot close (the written address, or another
   name, with that same DNS) was left in "What is assumed".
2. **The "does not resolve" message delivered the database's server (promise: the rejection says no
   more).** It said `<servidor>, from DATABASE_URL, could not be resolved`. That source message
   is read by whoever tests a connection (`connection.manage`) and by whoever runs a query and sees the
   whole connection (`query.edit`): with DNS down, any of them saw the server of the
   database, of Redis or of what was declared. Now it says the variable and the code, and that the
   installation's log names the server; the name goes only to the log, which already noted it.
3. **A service written as `0.0.0.0` or `::` stayed open through `127.0.0.1` (promise: "by
   address").** `postgres://…@0.0.0.0:5432/…` is an address that the configuration accepts and that
   the driver connects to: it reaches this machine. The list kept it as any
   address, which no destination equals (as a destination it is always blocked), and `127.0.0.1:5432` and
   `localhost:5432` got through. Now `hostOf` (`installation.ts`) counts it as this machine, the same
   as any address of `127.0.0.0/8` and its forms in IPv6.

What the review leaves written and did not change:

- **The rejection says which service it is** ("this installation's database"), and it stays so: the
  orchestrator decided it on 23-Nov-2026, when the review consulted them. The rule is that the source's
  message never brings a server or an address that the person has not written; saying what
  they wrote is fine, and it was part of the approved design. Keeping the service quiet hardly
  protects: with private networks open, a rejected private destination already is a service of the
  installation, and the port says which one. That rule now has its test ("ningún rechazo le entrega
  a la persona un servidor ni una dirección de la configuración").
- **The minor ones**, for an issue: there is no walk with the whole protection on serverless or in the
  image test (both carry the way out `database`); a warning in the log for each
  attempt and each name that does not resolve; with `deny` or a list of ranges, a private destination
  that the rule rejects anyway waits for the list and can answer `unavailable`; the list is
  resolved whole even though only the entries of the destination's port matter; and the row `RS-02`
  names what is left only for the database, when it holds the same for the app and the store on a
  public address.

## Note (24-Nov-2026): the remote file

The review of boundary F1-4 (the internal log, serious one 1) showed that, with this
factory rule, a remote file link (task 22) reads as a table any service of the internal
network that is not the installation's and asks for no password. For example, a panel or a file server.
Task 22 said "an internal destination is rejected". The team decided that this rule wins. "Internal
destination" means what the installation's rule does not allow. The plan and ADR 0108 say so
from that day. The test that builds the gate like the app, with the factory configuration, goes in another
change.

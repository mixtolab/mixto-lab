# 0025. Connector network destinations

Date: 2026-11-18. Status: the builder's proposal, reviewed in another session on the same day
(see "Changes from the review", at the end). Task 4 of F1. What is marked as a proposal was not
asked for. Brought up to date on 2026-11-23 with rule 3 of the plan (ADR 0121): see "The
installation's own services", at the end.

What was asked: validating the network destination after resolving the name and before connecting.
Cloud metadata addresses and link-local ones are always blocked. Private
networks are allowed or not according to a setting of the installation, and by default they are allowed
(a closed decision of the plan: whoever installs for themselves usually has their databases on their network). It is
finished when metadata addresses are always blocked, also after a redirect
or a name that resolves to them.

## Decision

**A single door to the network** (`@mixto/connectors/network`, `createGuardedNetwork`). It is the
`ConnectorNetwork` of the contract (ADR 0022) with its two paths:

- `endpoint({ host, port })`, for drivers that open their own socket (a database).
  It resolves the name to **all** its addresses, checks each one and returns the first
  checked address, written again from what was read, together with the written name
  (`serverName`), which is what the certificate is checked against. The connector connects to that address, not to the name: a name that
  changes address between the check and the connection does not skip the rule.
- `fetch(url, init)`, for HTTP sources. It checks the destination the same as `endpoint` and
  connects to the checked address. **It follows redirects on its own**, and each hop goes
  through the same check as the first. If a name resolves to several addresses and a single one
  is forbidden, it is not used. The connection goes out directly from this process, with agents of its own: it does not
  use Node's global agent or a proxy the environment may have set.

**Classes of addresses** (`addresses.ts`). The check looks at the address already resolved, never at the
written text: `2130706433`, `0x7f.1` or a name pointing to an internal address end up
in the same check. An IPv6 that carries an IPv4 inside (IPv4 written as IPv6, NAT64,
6to4, ISATAP) counts as the more restrictive of the two.

| Class                                  | What falls there                                                                                                       | Rule                                                                                     |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `metadata`                             | The known addresses where a cloud hands out credentials, also those that fall in private, shared or public ranges      | Always blocked                                                                           |
| `link_local`                           | `169.254.0.0/16`, `fe80::/10` and every IPv6 with zone                                                                 | Always blocked                                                                           |
| `unspecified`, `multicast`, `reserved` | `0.0.0.0/8`, `::`, multicast, documentation, benchmarking, broadcast, `240.0.0.0/4`, and IPv6 outside what is assigned | Always blocked                                                                           |
| `loopback`, `private`, `shared`        | This machine, `10/8`, `172.16/12`, `192.168/16`, `fc00::/7`, `100.64.0.0/10`                                           | According to `CONNECTOR_PRIVATE_NETWORKS`, except the installation's services (ADR 0121) |
| `public`                               | Everything else                                                                                                        | Allowed, except `CONNECTOR_BLOCKED_NETWORKS` and the installation's services, by name    |

**The installation's setting** (`core`, `config.ts`):

- `CONNECTOR_PRIVATE_NETWORKS`: `allow` (by default), `deny`, or a list of private addresses or
  ranges that are reached.
- `CONNECTOR_BLOCKED_NETWORKS`: ranges that are blocked besides, public or private.

The configuration checks the form on starting, and startup builds the rule at once: if a
range cannot be read, the app does not start and the error names the variable.

**Connectors do not go out to the network on their own.** `scripts/check-deps.mjs` adds rule 5:
the code of `@mixto/connectors` (outside `src/network/`) and of every package `@mixto/connector-*`
does not import `net`, `tls`, `http`, `https`, `http2`, `dns`, `dgram` or `undici`, or call the
global `fetch`, `WebSocket`, `XMLHttpRequest` or `EventSource`. It asks its context for the network. It does not
hold for test files (`*.test.*`), which bring up fake servers on the machine
itself (proposal of the review of task 5, ADR 0026).

**The app builds one network per process** (`apps/web/src/server/connector-network.ts`,
`getConnectorNetwork`), with the configuration's rule. It is the one the connections
service (ADR 0024) and the tasks that open a session receive.

**No error writes the whole address.** An address can bring a credential (in the
user, in the path or in a parameter like `?token=`), and ADR 0024 left that rule for this
task. The door writes nothing in the log, and its errors name only the server: an
address that cannot be read, one with a user, a forbidden destination, a name that does not exist,
a server that does not answer or a redirect that cannot be read bring neither the path nor the
parameters. `URL`'s error, which does bring the whole address, is not saved as cause.

## Proposals (they were not asked for)

- **Addresses that are not routed are also always blocked** (documentation, benchmarking,
  broadcast, multicast, unassigned IPv6), not only metadata and link-local.
  No real database lives there, and some serve to reach odd places.
- **The known metadata addresses are named one by one**, because several are not
  link-local (they fall in private, shared or public ranges) and a setting that opens those networks
  must not open them.
- **The list of blocked ranges** (`CONNECTOR_BLOCKED_NETWORKS`), for whoever wants to leave
  out a part of their network, or the installation's own database, without closing everything.
- **Redirects**: at most 5; `303`, and `301`/`302` of a `POST`, go on as `GET` without
  body; `307` and `308` repeat the method and the body. On moving to another origin
  `authorization`, `cookie` and `proxy-authorization` are not carried over. `redirect: "manual"` returns the
  redirect without following it and `redirect: "error"` fails.
- **`fetch` accepts only `http` and `https`, without user or password in the address**, and cuts
  a request without response after 30 seconds.
- **A forbidden destination is a configuration error of the source** (`SourceError` of class
  `configuration`, "That destination is not allowed"). The source's message says the name and
  the class of address, never the address it resolved to.
- **The rule of `check-deps`** against going out to the network outside the door.

## What it costs

- **The list of metadata addresses cannot be complete.** The known ones are there, but there are
  clouds that hand out metadata at any address of their private network (that of the
  network's router, for example). Whoever installs there adds it to `CONNECTOR_BLOCKED_NETWORKS`;
  the installation guide says so.
- **Connectors do not go out through the environment's proxy.** On a network that only lets traffic out
  through a proxy, outside sources are not reached. Going through it is a transport, and
  if added it must check the destination on the other side.
- The classes that are always blocked have no setting that opens them. An installation with a
  database in one of those ranges (there are internal networks built on `198.18.0.0/15` or `240.0.0.0/4`)
  cannot connect it. If the case appears, that range moves to the private class.
- Of a name with several addresses the first is used. If that one does not answer, the
  next is not tried.
- With the default value, a connection can point to anything on the private network that
  is not a service of the installation itself (since another change, see at the end). To get in it needs its
  credentials, but it can know whether a port answers. The installation guide says when to use
  `deny` or a list.
- A name that resolves to an allowed address and to a forbidden one is not used, even if the
  allowed one is the good one.
- The check of `check-deps` reads the text: it does not see a `fetch` saved in another variable or
  brought by a third-party dependency. It is a barrier for mistakes, not for someone who
  wants to skip it; the rest is covered by the review of each connector.
- `fetch` builds the response from `node:http`: it does not speak HTTP/2 and does not decompress on its own.

## For the tasks that follow

- **Task 6 (routes and screens).** It builds the connections service with `getConnectorNetwork()`.
  A forbidden destination arrives as the test's diagnosis, with its source message.
- **Connector tasks (9 and those of each source).** The driver asks for `endpoint` and connects
  to `host` with `serverName` for the certificate; it does not resolve the name on its own. The HTTP
  ones use `context.network.fetch`.
  - A driver that discovers servers on its own (the nodes of a cluster, a name
    registry, an address the source itself delivers) skips the door: that is switched off, or
    each discovered server goes through `endpoint` before connecting.
  - On moving to another origin, `fetch` removes `authorization`, `cookie` and `proxy-authorization`,
    but does not know of a credential that travels in another header or in the body, and `307` and `308`
    repeat the body. A request that carries such a credential goes with `redirect: "error"`.

## How it is tested

- **The task's condition**, in `guarded-network.test.ts`: metadata addresses are
  blocked in all their forms (IPv4, IPv6, IPv4 inside IPv6, NAT64, 6to4), through a name that
  resolves to them, after a redirect with each code, after a chain of redirects, with
  a name that changes address between the check and the connection, and with private
  networks wide open.
- `guarded-network.test.ts` (24 tests after the review) uses a local HTTP server and a
  fake resolver. Three of them look for a credential put in the address in the whole
  text of each error, causes included, on each failure path and after a redirect;
  `addresses.test.ts` (14) covers reading addresses, writing them again, their classes and the rule.
- `guarded-network.tls.test.ts` (3): through a secure connection, with a test certificate.
- `connector-network.test.ts` in the app: the network built from the variables, with `allow`,
  `deny`, a list and blocked ranges. `config.test.ts` and `instrumentation-node.test.ts`:
  a badly written setting does not let it start.
- `check-deps.test.mjs`: a connector that imports `node:net` or calls the global `fetch` does not pass.

## Changes from the review

Cold review of 2026-11-18, in another session, with the plan's reviewer model. The task's
condition was met for everything its test knew: the odd ways of writing an
address (a number, hexadecimal, octal, IPv4 inside IPv6), a name that resolves to a
forbidden address, each redirect and the DNS change between checking and connecting are
closed by design, because the resolved address is checked and that one is connected to. The review
looked for where the connection could fail to go to the checked address and which addresses were missing.
What it found was closed, with a test that fails with the previous code.

**The check could be skipped**

- **With an environment proxy, the connection did not go to the checked address.** `fetch`
  used Node's global agent. If the installation tells Node to go out through a proxy
  (`NODE_USE_ENV_PROXY` with `HTTP_PROXY`), that agent hands the request to the proxy with
  the name, and it is the proxy that resolves it and connects: the check looked at one
  address and the connection went to another, exactly what the task asks to prevent. Now each door has
  its agents and goes out directly. In passing, it does not share connections opened by other code.
- **IPv6 metadata addresses were missing.** There was only one address of the block
  `fd00:ec2::/32`; in that block is also the one that hands out credentials to each container
  (`fd00:ec2::23`), and being of a private network it passed with the default value. Now the whole
  block is blocked, and `fd00:42::42`, `fd00:a9fe:a9fe::1` and
  `fd00:c1::a9fe:a9fe`, which other clouds use, are added.
- **The retired forms of carrying an IPv4** (`::a.b.c.d` and `::ffff:0:a.b.c.d`) came out as
  public when the IPv4 was. No system uses them to reach that IPv4: now they are
  reserved. ISATAP is also recognized, where the IPv4 goes at the end of an address of
  any network, and `2001:2::/48` (benchmarking) is left reserved.
- **The text received was delivered, not the checked address.** `endpoint` returned what
  the person wrote or what the resolver gave. If whoever reads that text afterwards understands it
  differently, it connects somewhere else. Now the address is delivered written again from what
  was read (`formatIp`). And a dotted IPv4 is only accepted at the end of an IPv6
  (`1.2.3.4::` was read as an address).

**Failures that did not cut or came out wrong**

- **A name that does not resolve left things waiting** (the automatic reviewer marked it): the
  question for the name had no deadline or looked at cancellation. Now it goes into the same deadline
  as the request and is cut on canceling. It is an error of class `timeout`.
- **Several network failures came out as a failure of the connector**, that is, as an internal error without
  detail: network unreachable, without IPv6, a secure connection asked of a port that does not speak it,
  a response that is not HTTP, a status out of range. Now they are source errors of
  class `unavailable`, and name only the server. The error of an unreadable response brings
  attached the bytes the server sent: it is not saved as cause.
- On removing the body in a redirect the other headers that describe it go too.

**Proposals of the review** (they were not asked for, they go by default): blocking
`fd00:ec2::/32` whole and the three new addresses; treating the retired forms as reserved;
recognizing ISATAP; that connectors not go out through the environment's proxy; rule 5 of
`check-deps` also sees a loose call (`fetch(url).then(...)`, `void fetch(url)`).

**What was reviewed and stayed the same**: that no whole address is written (the door does not
write in the log; startup notes only `allow`, `deny` or `list`; errors name the
server and, in the cause, at most the numeric address and the port, never the path or the
parameters); the rules of redirects; the certificate checked against the written
name (now with a test); the setting and its reading on starting.

**Left open**

- The metadata list is still a list: see "What it costs".
- With `allow`, this machine is within reach, except the ports of the installation's
  services. On a platform that hands out credentials through a port of the machine
  itself, that leaves them in view of whoever administers connections: that port is declared in
  `CONNECTOR_INSTALLATION_SERVICES`. The guide recommends `deny` or a list when it is used by persons
  who should not see the network.
- A NAT64 translation with a prefix of the network's own (not the known one) is not recognized: there a
  public IPv6 could lead to an internal IPv4.
- There is no deadline for the whole download of a response, only for silence; the caller
  puts its own with its signal.

## The installation's own services (2026-11-23)

Rule 3 of the plan (the internal log) now says: private networks come open,
but the installation's own services are always blocked. The detail is in ADR 0121;
here, what changes in this one:

- **An exception to `allow`.** The app's database (`DATABASE_URL`), its store (`S3_ENDPOINT`), its
  cache (`REDIS_URL`), the app (`APP_URL` and the `PORT` it listens on) and what the installation
  declares in `CONNECTOR_INSTALLATION_SERVICES` (in the compose, `app,proxy`) are not reached from
  a connection, with any value of `CONNECTOR_PRIVATE_NETWORKS`. What is always blocked still goes
  first; then the installation's services; then the blocked ranges and private
  networks.
- **The way out, `CONNECTOR_INSTALLATION_ALLOW`** (`database`, `files`, `cache`, `app`), for whoever
  has their data on purpose on the same server as the app. It never opens the app's port or what is
  declared.
- **How it is compared (the team's decision).** A destination with some private address or of this
  machine is compared by resolved address and port, and this machine is a single destination. One with
  all its addresses public is compared by name (in a single form) and port, plus the IPs
  written in the configuration: many sites fit in one public address. The review added that it is always compared by name, also the private destination: that way a service's
  name is rejected even if the DNS answers the list with another address.
- **What is assumed.** An IP of a dedicated public database that only accepts the app is indeed
  reached, if the connection writes it instead of the name. It needs its password, and another change will limit
  the attempts. Whoever wants to close it writes that IP in `CONNECTOR_INSTALLATION_SERVICES`.
- **A name of the list that does not resolve** rejects the attempt (`unavailable`) saying which
  variable it comes from; which one it is, only the log says: it is not guessed.

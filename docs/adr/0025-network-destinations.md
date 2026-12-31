# 0025. Connector network destinations

Phase and task: F1 · 4

Date: 2026-11-18. Status: the builder's proposal, reviewed in another session on the same day
(see "Changes from the review", at the end). Task 4 of F1. What is marked as a proposal was not
asked for. Brought up to date on 2026-11-23 with rule 3 of the plan (ADR 0121): see "The
installation's own services", at the end.

The request: validate the network destination after resolving the name and before connecting. Cloud
metadata addresses and link-local addresses are always blocked. Private networks are allowed or not
according to an installation setting, and by default they are allowed (a settled decision of the plan:
people who install for themselves usually have their databases on their own network). It is done when
metadata addresses are always blocked, including after a redirect or through a name that resolves to
them.

## Decision

**A single door to the network** (`@mixto/connectors/network`, `createGuardedNetwork`). It is the
contract's `ConnectorNetwork` (ADR 0022) with its two paths:

- `endpoint({ host, port })`, for drivers that open their own socket (a database). It resolves the name
  to **all** its addresses, checks each one and returns the first checked address, rewritten from what
  was parsed, together with the name as written (`serverName`), which is what the certificate is checked
  against. The connector connects to that address, not to the name: a name that changes address between
  the check and the connection cannot get around the rule.
- `fetch(url, init)`, for HTTP sources. It checks the destination like `endpoint` and connects to the
  checked address. **It follows redirects itself**, and each hop goes through the same check as the
  first. If a name resolves to several addresses and even one is forbidden, the name is not used. The
  connection goes out directly from this process, with its own agents: it does not use Node's global
  agent or any proxy the environment may have configured.

**Address classes** (`addresses.ts`). The check looks at the resolved address, never at the written
text: `2130706433`, `0x7f.1` or a name pointing to an internal address all end up in the same check. An
IPv6 address that carries an IPv4 inside (IPv4 written as IPv6, NAT64, 6to4, ISATAP) counts as the more
restrictive of the two.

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

The configuration checks the format at startup, which also builds the rule right away: if a range cannot
be parsed, the app does not start and the error names the variable.

**Connectors do not reach the network on their own.** `scripts/check-deps.mjs` adds rule 5: the code of
`@mixto/connectors` (outside `src/network/`) and of every `@mixto/connector-*` package does not import
`net`, `tls`, `http`, `https`, `http2`, `dns`, `dgram` or `undici`, and does not call the global
`fetch`, `WebSocket`, `XMLHttpRequest` or `EventSource`. It asks its context for the network. The rule
does not apply to test files (`*.test.*`), which bring up fake servers on the machine itself (proposal
of the review of task 5, ADR 0026).

**The app builds one network per process** (`apps/web/src/server/connector-network.ts`,
`getConnectorNetwork`), with the configured rule. It is what the connections service (ADR 0024) and the
tasks that open a session receive.

**No error writes the full URL.** A URL can carry a credential (in the user, the path or a parameter
like `?token=`), and ADR 0024 left that rule to this task. The door writes nothing to the log, and its
errors name only the server: an unparseable URL, one with a user, a forbidden destination, a nonexistent
name, a server that does not answer or an unparseable redirect include neither the path nor the
parameters. `URL`'s error, which does include the full URL, is not kept as the cause.

## Proposals (they were not asked for)

- **Non-routable addresses are also always blocked** (documentation, benchmarking, broadcast, multicast,
  unassigned IPv6), not only metadata and link-local. No real database lives there, and some can be used
  to reach odd places.
- **The known metadata addresses are listed one by one**, because several are not link-local (they fall
  in private, shared or public ranges) and a setting that opens those networks must not open them.
- **The list of blocked ranges** (`CONNECTOR_BLOCKED_NETWORKS`), for anyone who wants to leave out part
  of their network, or the installation's own database, without closing everything.
- **Redirects**: at most 5; `303`, and `301`/`302` of a `POST`, continue as `GET` with no body; `307`
  and `308` repeat the method and the body. When moving to another origin, `authorization`, `cookie` and
  `proxy-authorization` are not carried over. `redirect: "manual"` returns the redirect without
  following it and `redirect: "error"` fails.
- **`fetch` accepts only `http` and `https`, with no user or password in the URL**, and cuts off a
  request with no response after 30 seconds.
- **A forbidden destination is a source configuration error** (`SourceError` of class `configuration`,
  "That destination is not allowed"). The source message gives the name and the class of address, never
  the address it resolved to.
- **The `check-deps` rule** against reaching the network outside the door.

## What it costs

- **The list of metadata addresses cannot be complete.** The known ones are there, but some clouds serve
  metadata on any address in their private network (the network router's, for example). Anyone
  installing there adds it to `CONNECTOR_BLOCKED_NETWORKS`; the installation guide says so.
- **Connectors do not go out through the environment's proxy.** On a network that only allows outbound
  traffic through a proxy, outside sources are unreachable. Going through it would be a transport, and
  if added it must check the destination on the other side.
- No setting opens the classes that are always blocked. An installation with a database in one of those
  ranges (some internal networks are built on `198.18.0.0/15` or `240.0.0.0/4`) cannot connect it. If
  the case comes up, that range moves to the private class.
- For a name with several addresses, the first is used. If it does not answer, the next is not tried.
- With the default value, a connection can point to anything on the private network that is not one of
  the installation's own services (since a later change, see the end). Getting in needs its credentials,
  but it can find out whether a port answers. The installation guide says when to use `deny` or a list.
- A name that resolves to both an allowed address and a forbidden one is not used, even if the allowed
  one is the right one.
- The `check-deps` check reads the text: it does not see a `fetch` stored in another variable or brought
  in by a third-party dependency. It is a barrier against mistakes, not against someone who wants to get
  around it; reviewing each connector covers the rest.
- `fetch` builds the response from `node:http`: it does not speak HTTP/2 and does not decompress by
  itself.

## For the tasks that follow

- **Task 6 (routes and screens).** It builds the connections service with `getConnectorNetwork()`. A
  forbidden destination arrives as the test's diagnosis, with its source message.
- **Connector tasks (9 and those for each source).** The driver asks for `endpoint` and connects to
  `host` with `serverName` for the certificate; it does not resolve the name itself. HTTP connectors use
  `context.network.fetch`.
  - A driver that discovers servers by itself (the nodes of a cluster, a name registry, an address the
    source itself returns) bypasses the door: that is turned off, or each discovered server goes through
    `endpoint` before connecting.
  - When moving to another origin, `fetch` removes `authorization`, `cookie` and `proxy-authorization`,
    but it does not know about a credential carried in another header or in the body, and `307` and
    `308` repeat the body. A request carrying such a credential is sent with `redirect: "error"`.

## How it is tested

- **The task's condition**, in `guarded-network.test.ts`: metadata addresses are blocked in all their
  forms (IPv4, IPv6, IPv4 inside IPv6, NAT64, 6to4), through a name that resolves to them, after a
  redirect with each status code, after a chain of redirects, with a name that changes address between
  the check and the connection, and with private networks wide open.
- `guarded-network.test.ts` (24 tests after the review) uses a local HTTP server and a fake resolver.
  Three of them look for a credential placed in the URL in the whole text of each error, causes
  included, on each failure path and after a redirect; `addresses.test.ts` (14) covers parsing
  addresses, rewriting them, their classes and the rule.
- `guarded-network.tls.test.ts` (3): over a secure connection, with a test certificate.
- `connector-network.test.ts` in the app: the network built from the variables, with `allow`, `deny`, a
  list and blocked ranges. `config.test.ts` and `instrumentation-node.test.ts`: a malformed setting
  prevents startup.
- `check-deps.test.mjs`: a connector that imports `node:net` or calls the global `fetch` does not pass.

## Changes from the review

Cold review on 2026-11-18, in another session, with the plan's reviewer model. The task's condition was
met for everything its test knew: odd ways of writing an address (a number, hexadecimal, octal, IPv4
inside IPv6), a name that resolves to a forbidden address, each redirect and a DNS change between
checking and connecting are closed by design, because the resolved address is checked and that is the
one connected to. The review looked for places where the connection could fail to go to the checked
address, and for missing addresses. What it found was closed, with a test that fails with the previous
code.

**The check could be skipped**

- **With an environment proxy, the connection did not go to the checked address.** `fetch` used Node's
  global agent. If the installation tells Node to go through a proxy (`NODE_USE_ENV_PROXY` with
  `HTTP_PROXY`), that agent hands the proxy the request with the name, and the proxy resolves and
  connects: the check looked at one address and the connection went to another, exactly what the task
  asks to prevent. Now each door has its own agents and goes out directly. Nor does it share connections
  opened by other code.
- **IPv6 metadata addresses were missing.** Only one address of the `fd00:ec2::/32` block was listed;
  the same block holds the one that hands credentials to each container (`fd00:ec2::23`), and being in a
  private network it passed with the default value. Now the whole block is blocked, and `fd00:42::42`,
  `fd00:a9fe:a9fe::1` and `fd00:c1::a9fe:a9fe`, used by other clouds, are added.
- **The retired forms of carrying an IPv4** (`::a.b.c.d` and `::ffff:0:a.b.c.d`) came out as public when
  the IPv4 was. No system uses them to reach that IPv4: now they are reserved. ISATAP, where the IPv4
  sits at the end of an address from any network, is also recognized, and `2001:2::/48` (benchmarking)
  is now reserved.
- **The text received was returned, not the checked address.** `endpoint` returned what the person typed
  or what the resolver gave. If whoever reads that text later interprets it differently, it connects
  somewhere else. Now the address is returned rewritten from what was parsed (`formatIp`). And a dotted
  IPv4 is only accepted at the end of an IPv6 (`1.2.3.4::` was parsed as an address).

**Failures that did not cut off or came out wrong**

- **A name that did not resolve left calls waiting** (flagged by the automatic reviewer): the name
  lookup had no deadline and ignored cancellation. Now it falls under the same deadline as the request
  and is cut off on cancel. It is an error of class `timeout`.
- **Several network failures came out as a connector failure**, that is, as an internal error with no
  detail: network unreachable, no IPv6, a secure connection requested from a port that does not speak
  it, a response that is not HTTP, a status out of range. Now they are source errors of class
  `unavailable`, and name only the server. The error for an unreadable response carries the bytes the
  server sent: it is not kept as the cause.
- When the body is dropped in a redirect, the other headers describing it are dropped too.

**Proposals of the review** (not requested; they apply by default): blocking the whole of
`fd00:ec2::/32` and the three new addresses; treating the retired forms as reserved; recognizing ISATAP;
having connectors not go out through the environment's proxy; rule 5 of `check-deps` also catches a bare
call (`fetch(url).then(...)`, `void fetch(url)`).

**What was reviewed and left as it was**: that no full URL is written (the door writes nothing to the
log; startup records only `allow`, `deny` or `list`; errors name the server and, in the cause, at most
the numeric address and the port, never the path or the parameters); the redirect rules; the certificate
checked against the name as written (now with a test); the setting and how it is read at startup.

**Left open**

- The metadata list is still a list: see "What it costs".
- With `allow`, this machine is within reach, except the ports of the installation's services. On a
  platform that serves credentials on a port of the machine itself, that leaves them visible to whoever
  administers connections: that port is declared in `CONNECTOR_INSTALLATION_SERVICES`. The guide
  recommends `deny` or a list when the app is used by people who should not see the network.
- A NAT64 translation with a network-specific prefix (not the well-known one) is not recognized: there a
  public IPv6 could lead to an internal IPv4.
- There is no deadline for downloading a whole response, only for silence; the caller sets its own with
  its signal.

## The installation's own services (2026-11-23)

Rule 3 of the plan (the internal log) now says: private networks are open by default, but the
installation's own services are always blocked. Details in ADR 0121; here, what changes in this one:

- **An exception to `allow`.** The app's database (`DATABASE_URL`), its store (`S3_ENDPOINT`), its cache
  (`REDIS_URL`), the app itself (`APP_URL` and the `PORT` it listens on) and whatever the installation
  declares in `CONNECTOR_INSTALLATION_SERVICES` (in the compose file, `app,proxy`) cannot be reached
  from a connection, whatever the value of `CONNECTOR_PRIVATE_NETWORKS`. What is always blocked still
  comes first; then the installation's services; then blocked ranges and private networks.
- **The way out, `CONNECTOR_INSTALLATION_ALLOW`** (`database`, `files`, `cache`, `app`), for someone who
  deliberately keeps their data on the same server as the app. It never opens the app's port or what is
  declared.
- **How they are compared (the team's decision).** A destination with some private address, or one of
  this machine, is compared by resolved address and port, and this machine counts as a single
  destination. One whose addresses are all public is compared by name (in a single form) and port, plus
  the IPs written in the configuration: many sites share one public address. The review added that the
  name is always compared, for private destinations too: that way a service's name is rejected even if
  DNS answers the list with another address.
- **What is assumed.** The IP of a dedicated public database that only accepts the app can indeed be
  reached, if the connection gives it instead of the name. It needs its password, and another change
  will limit attempts. Whoever wants to close it writes that IP in `CONNECTOR_INSTALLATION_SERVICES`.
- **A listed name that does not resolve** rejects the attempt (`unavailable`), saying which variable it
  comes from; only the log says which name it is: it is not guessed.

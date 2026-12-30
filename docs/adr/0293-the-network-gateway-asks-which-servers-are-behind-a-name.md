# 0293. The network gateway asks which servers are behind a name

Phase and task: F1b · 5

Date: 2026-12-28. Follows ADR 0278. Status: **approved**: accept the `mongodb+srv://` addresses of
MongoDB Atlas, only with the server name, by widening the common connector contract. What is marked as a proposal was not part of
that approval.

## What is asked

An address such as `mongodb+srv://group.example.test` does not list servers: it carries a name, and the
list is in the DNS (SRV records). A connector cannot ask the DNS on its own, because all its network
access goes through `context.network`.

## Decisions

1. **`ConnectorNetwork` gains `discover({ host, service })`**, which answers with the list of servers.
   - It is optional: a path that cannot ask (a tunnel) does not have it. The app always provides it. The
     other connectors stay as they are and the contract version stays at 3.
   - What it answers is **where one wants to go, not where one may go**. It has the same type as a
     destination typed by hand, and only `endpoint` turns it into an address to connect to, with the same
     rules: metadata, private networks, services of the installation itself.
   - **Nothing is stored.** Every connection asks again for the list and for the address of each server,
     and connects to the checked address, not to the name. If the DNS changes later, what is new is
     checked just the same.
   - An answer with an impossible server (port 0, a name that is not a name) is rejected as a whole.
2. **Every server has to be of the same domain as the name.** It is the rule MongoDB asks of any driver.
   With a single one of another domain, no server is connected to. It does not replace the check at the
   gateway: it is added to it.
3. **The address goes in the same field as the servers, and only with its name**:
   `mongodb+srv://group.example.test`. The `servers` form of ADR 0295 accepts it, on its own and with
   nothing else in it: no user, password, port, database or options. Each of those has its own field, and a
   text that can carry anything would leave room for a password in a field that is not encrypted. The error
   says what to leave. The form names no source: it accepts any `<source>+srv://`. This is
   narrower than taking the whole address as the provider gives it, and it was approved that way.
4. **The TXT record is not read.** MongoDB uses it for three things: the database where the user is, which
   is already a field; the name of the set, which the server itself says; and whether there is a load
   balancer, which is not supported. Reading it would widen the contract further and gain nothing.
   Proposal.

## What is assumed, and what happens if it fails

- **That the name server of the installation answers SRV records.** If it does not, the connection test
  fails at the first step and says it is the name server, not the source. Names written by hand on the
  machine (`/etc/hosts`) do not work for this question.
- **That the user is in the `admin` database**, as in Atlas. If it is in another one, it is chosen in its
  field.

## Checked

- Against a set of three MongoDB 8.0.40 servers with encryption, a password and its own name server: it
  finds the primary, reads from a copy when asked, verifies the certificate with the name of each server,
  and tells apart a wrong password, a server of another domain, a name that does not exist and a DNS that
  does not answer.
- With tests: a server that the DNS later moves to the metadata address is not reached.
- **Not tried: the real MongoDB Atlas.** It needs an account. Nor a sharded cluster (`mongos`).

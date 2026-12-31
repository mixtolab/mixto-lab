# 0278. MongoDB is loaded into the store, and each server is reached through the network gateway

Phase and task: F1b · 5

Date: 2026-12-28. Task 5 of F1b. Status: **proposed**. It does not change the connector contract, the app
or the database. What is marked as a proposal was not asked for.

## What is asked

Read a collection, load it into the store and query it with SQL, along the same path as a resource of
an API (ADR 0091). Finished when a collection with nested documents is loaded, queried and
refreshed by hand.

## Decisions

1. **The collection is named in the options; there is no catalog.** The loads screen is that of the
   connectors that read by options, and a catalog asks for the columns of each resource, which in MongoDB
   do not exist until the documents are read. If the name is wrong, the error says which ones there are.
2. **The columns come from looking at documents.** By default 10,000: half from the start and
   half from the most recent ones, because the new fields are there. Of a view or a time
   series, only from the start: sorting them would cost reading them whole. With 0 all are looked at and it takes
   about twice as long. None is kept in memory.
   - **A field that was not in the ones looked at stops the read and says which one it is.** Losing a
     column without warning is worse than a load that fails, and the previous one stays whole. Whoever prefers
     something else chooses "Dejarlo fuera".
   - A document inside another becomes columns (`cliente.nombre`), up to three levels by
     default. Lists and what is deeper stay as JSON.
   - MongoDB does say the type of each value: a text shaped like a date stays as text, and the
     person corrects it in the preview. A long integer next to a floating point one becomes
     decimal, so as not to lose digits. A value that does not fit in its column is an error that names the
     column, never the value. It also applies to a number that would lose digits in a floating column,
     whether the person chose it or it came out of looking: the error says to choose decimal.
   - The byte cap is counted per pass, and there are two (looking and delivering): up to
     twice the cap can be read from the source. What is delivered never exceeds it. Counting them together would reject a collection that fits.
3. **The driver does not look for servers on its own.** The official driver knows how to find the servers of
   a replica set and connect with the names they announce. Those names are said by the
   source: a source could announce an internal service, and following it would skip the destination
   check. Here each server, whether the person wrote it or another announces it, is requested from
   `context.network.endpoint`, and the driver receives a single address already checked. There is a test: to
   an announced server that the gateway does not allow no connection is opened.
   - A read uses one server and does not change. If that server stops serving, the read fails and is
     requested again: a cursor does not survive that change either.
   - The certificate is compared with the written or announced name, before sending the credential.
4. **Read only by construction.** The server is asked for `find` with a condition in JSON. The
   conditions that run code on the server (`$where`, `$function`, `$accumulator`) are rejected.
   The connection test reads the account's permissions and warns if it can write, or if the server
   has access control off.
5. **Cancelling kills the session on the server (`killSessions`).** It was measured with a slow read: closing
   the connection, or the driver's own cancellation, leave the server working. Killing the session
   stops it at once and an account that only reads can do it. Besides, each request carries its deadline,
   in case the cut does not arrive.
6. **Driver `mongodb` 7.10.1 (Apache-2.0).** 8.0.0 was seven days old when choosing. Its optional
   packages (Kerberos, compression, field encryption) are not installed.
7. **The test server is `mongo:8.0`**, the community edition, with the SSPL license. It is only used
   for testing: it does not travel with the product. The gate requires it since this PR.

## What is assumed, and what happens if it fails

- **That `_id` grows with time**, as the identifier that MongoDB puts by itself does. If not, the "most
  recent" are any other documents, and a field that was not seen stops the read with its name.
- **That nobody changes the collection while it is read.** MongoDB does not give a fixed snapshot to a common cursor: a
  document that changes place can be missing or come twice. The same happens with any long
  read of MongoDB and it is corrected on refreshing.
- **That the server reports the permissions** (`connectionStatus`). A compatible service that does not
  say them is left as "it is not known whether it can write", and is read the same.

## What is not in

- The `mongodb+srv://` addresses, which is what MongoDB Atlas hands over on copying. They came in later, with
  [ADR 0293](0293-the-network-gateway-asks-which-servers-are-behind-a-name.md).
- Signing in with a certificate, with the company directory or with a cloud identity.
- Querying MongoDB directly, without loading.
- A column name of more than 63 bytes does not fit in the store and the load fails. It is avoided by flattening
  fewer levels.

## Verified

Against MongoDB 8.0.40: the conformance suite (17 pass, 11 do not apply), the types, the fields
that appear later, the caps, cancellation, permissions and encryption; the reference data
give the announced answers; and in the app, loading, querying and refreshing, with five different failures
that leave the previous load whole. By hand, a real replica set with three servers. **Not
tested:** MongoDB Atlas, a sharded cluster (`mongos`), Amazon DocumentDB and Azure Cosmos DB.

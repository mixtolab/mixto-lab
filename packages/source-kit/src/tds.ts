/**
 * The SQL Server driver (`tedious`), with the repository's patch (`patches/tedious@20.6.0.patch`:
 * `decimal` and `money` as exact text).
 *
 * It lives here and not in the connector because the patch is declared for the whole repository: if
 * only the connector asked for it, deleting its folder would leave the patch unused and
 * `pnpm install` would fail (ADR 0095 and 0253).
 */
export { Connection, Request, TYPES } from "tedious";
export { connectInSequence } from "tedious/lib/connector.js";

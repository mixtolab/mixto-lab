/**
 * The real driver: here goes the code that talks to your source. Until you write it, the connector
 * cannot be used in an installation (the conformance suite runs with the fake one of
 * `testing/fake-source.ts`, and that is why it passes).
 *
 * Rules that are not negotiable (checked by the suite and rule 5 of `pnpm lint`):
 * - The network: the destination comes from `context.network.endpoint`, and an HTTP service, from
 *   `context.network.fetch`. Nothing of `net`, `http` or the global `fetch`.
 * - Source errors are translated into the seven classes with `SourceError`, with a fixed message in
 *   English that names no tables or values; the source message goes in `sourceMessage`.
 * - A secret is never written in an error or in the log.
 */
import { SourceError } from "@mixto/connectors";
import type { SourceDriver } from "./source";

// If your source is local (a file on the server, something embedded) there is no server to find:
// instead of `resolve` and `connect`, deliver only `open(config, context)` (`LocalDriver`, in
// `source.ts`), declare `local_files` in the manifest and remove `outbound_network`.
export const plantillaDriver: SourceDriver = {
  async resolve(config, context) {
    return context.network.endpoint({ host: config.host, port: config.port });
  },

  async connect() {
    // TODO(autor): open the connection to the source and return a `SourceLink`.
    throw new SourceError("unavailable", "This connector has no driver for its source yet");
  },
};

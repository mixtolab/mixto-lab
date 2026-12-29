/**
 * Loaded before the app in the walkthroughs installation (`serve.ts`), and only there: it leaves
 * the process's image network built (ADR 0212) with a single test origin,
 * `FLOWS_IMAGE_ORIGIN_HOST`, which leads to the image server the walkthrough brings up on this
 * machine (`FLOWS_IMAGE_ORIGIN_PORT`). Any other target is rejected as forbidden.
 *
 * Why this way: the production gateway never reaches this machine or the private network, and has
 * no setting to do so. The walkthrough needs a foreign origin that lives here, so this file brings
 * it, which is not part of the app: it is not in `src/`, no build carries it and
 * `scripts/test-widgets-in-build.mjs` fails if its mark appears in one. The app uses the network it
 * finds in the process (`getImageNetwork`) the same as the connector registry
 * (`conectores-de-prueba.ts`): the product does not change or carry test code.
 *
 * `serve.ts` builds it with esbuild into a loose file and passes it to Node with `--import`.
 */
import { type ConnectorNetwork, SourceError } from "@mixto/connectors";
import { FLOWS_IMAGE_ORIGIN_HOST, FLOWS_IMAGE_ORIGIN_PORT } from "./env";

/** The mark of this harness: if it appears in a build, the build carries test code. */
export const TEST_IMAGE_ORIGIN_MARK = "mx-marca-prueba-origen-imagenes";

const local = `http://127.0.0.1:${FLOWS_IMAGE_ORIGIN_PORT}`;

const network: ConnectorNetwork = {
  endpoint: () =>
    Promise.reject(new SourceError("configuration", "The test image network only fetches")),
  async fetch(input, init) {
    const url = new URL(String(input));
    if (url.protocol !== "https:" || url.hostname !== FLOWS_IMAGE_ORIGIN_HOST || url.port !== "") {
      throw new SourceError("configuration", "Only the test image origin is reachable", {
        sourceMessage: `${TEST_IMAGE_ORIGIN_MARK}: ${url.hostname} is not the test image origin`,
      });
    }
    // What the app sends (headers, manual redirect, deadline) reaches the server as is.
    return fetch(new URL(`${url.pathname}${url.search}`, local), { ...init, redirect: "manual" });
  },
};

const holder = globalThis as typeof globalThis & { __mixtoImageNetwork?: ConnectorNetwork };
holder.__mixtoImageNetwork = network;

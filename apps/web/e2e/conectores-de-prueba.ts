/**
 * Loaded before the app in the walkthroughs installation with fake connectors
 * (`serve.ts conectores`). It leaves the process's connector registry built with the test source of
 * `@mixto/connectors/testing`, which asks for a multi-line secret and repeats its secrets in
 * everything it returns. The app uses the registry it finds (`server/connectors.ts`) instead of
 * building its own: the product does not change or carry test code.
 *
 * `serve.ts` builds it with esbuild into a loose file and passes it to Node with `--import`.
 */
import { createConnectorRegistry } from "@mixto/connectors";
import { createLeakyConnector } from "@mixto/connectors/testing";

const registry = createConnectorRegistry();
registry.register(createLeakyConnector());

const holder = globalThis as typeof globalThis & { __mixtoConnectorRegistry?: unknown };
holder.__mixtoConnectorRegistry = registry;

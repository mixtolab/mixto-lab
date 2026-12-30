/**
 * Loaded before the app in the walkthroughs installation with fake connectors
 * (`serve.ts conectores`). It leaves the process's agent tool registry built with the two test ones.
 * The app uses the registry it finds (`server/agent-door/registry.ts`) instead of building its own:
 * the product does not change or carry test code.
 *
 * `serve.ts` builds it with esbuild into a loose file and passes it to Node with `--import`.
 */
import { buildToolRegistry } from "../src/server/agent-door/registry";
import { fakeTools } from "../src/server/agent-door/testing/tools";

const holder = globalThis as typeof globalThis & { __mixtoToolRegistry?: unknown };
holder.__mixtoToolRegistry = buildToolRegistry(fakeTools);

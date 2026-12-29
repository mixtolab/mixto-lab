/**
 * How the connection gate (ADR 0086) is hooked into a package's Vitest configuration:
 * `test: { ...connectionGate({ default: 8, files: { ... } }) }`.
 *
 * The only thing declared is how many connections a test file may have open at once (its
 * reservation), in the package configuration and not inside the files. The connection of the
 * reservation itself is added on its own.
 *
 * Node loads this file directly on reading the Vitest configuration: no relative imports and only
 * syntax Node understands without compiling.
 */
import { fileURLToPath } from "node:url";

export interface ConnectionGateSettings {
  /** Connections at once for a file that is not in `files`. */
  readonly default: number;
  /** Those of the files that need something else, by their path from the package folder. */
  readonly files?: Readonly<Record<string, number>>;
}

/** Name of the environment variable through which the configuration reaches the setup file. */
export const GATE_SETTINGS_ENV = "MIXTO_TEST_CONNECTIONS";

export function connectionGate(settings: ConnectionGateSettings): {
  setupFiles: string[];
  env: Record<string, string>;
} {
  return {
    setupFiles: [fileURLToPath(new URL("./test-gate-setup.ts", import.meta.url))],
    env: {
      [GATE_SETTINGS_ENV]: JSON.stringify({
        default: settings.default,
        files: settings.files ?? {},
      }),
    },
  };
}

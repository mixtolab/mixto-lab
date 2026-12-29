/**
 * Builds the console commands of whoever operates into loose files, with everything they use
 * inside: the image runs them with `node ops/<command>.mjs`, without the code or its dependencies.
 *
 * node build-ops.mjs [folder] (by default, dist)
 */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = fileURLToPath(new URL(".", import.meta.url));
const outdir = process.argv[2] ?? `${here}dist`;

await build({
  entryPoints: {
    "reset-link": `${here}src/ops/reset-link-main.ts`,
    "check-config": `${here}src/ops/check-config-main.ts`,
  },
  outdir,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  logLevel: "warning",
  // Some dependencies use `require`, which an ESM module does not bring.
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});

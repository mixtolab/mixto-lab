/**
 * Arma los comandos de consola de quien opera en archivos sueltos, con todo lo que usan
 * adentro: la imagen los corre con `node ops/<comando>.mjs`, sin el código ni sus dependencias.
 *
 *   node build-ops.mjs [carpeta]     (por defecto, dist)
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
  // Algunas dependencias usan `require`, que un módulo ESM no trae.
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});

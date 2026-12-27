// Corre al instalar (`pnpm install`, `pnpm fetch`): su huella queda en `pnpm-lock.yaml`
// (`pnpmfileChecksum`) y pnpm no instala con `--frozen-lockfile` si este archivo cambió sin el
// lockfile. Es código que se ejecuta en la máquina de quien instala; por eso es corto, no lee
// nada fuera del repo y no usa la red (ADR 0081, ADR 0049).
//
// Hace una sola cosa: la app (`@mixto/web`) lleva todos los conectores de `packages/connector-*`
// y todos los widgets de `packages/widget-*`, sin que sumar uno obligue a tocar
// `apps/web/package.json`. Qué es un conector y qué es un widget lo dice
// `scripts/connectors-installed.cjs` (ADR 0081 y 0166).
const { installedNames } = require("./scripts/connectors-installed.cjs");

function readPackage(pkg) {
  if (pkg.name !== "@mixto/web") return pkg;
  const dependencies = { ...pkg.dependencies };
  for (const name of installedNames(__dirname)) dependencies[name] = "workspace:*";
  return { ...pkg, dependencies };
}

module.exports = { hooks: { readPackage } };

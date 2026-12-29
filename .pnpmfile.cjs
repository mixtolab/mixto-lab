// Runs on install (`pnpm install`, `pnpm fetch`): its checksum stays in `pnpm-lock.yaml`
// (`pnpmfileChecksum`) and pnpm does not install with `--frozen-lockfile` if this file changed without
// the lockfile. It is code that runs on the machine of whoever installs; that is why it is short, reads
// nothing outside the repo and does not use the network (ADR 0081, ADR 0049).
//
// It does one thing only: the app (`@mixto/web`) carries every connector of `packages/connector-*`
// and every widget of `packages/widget-*`, without adding one forcing anyone to touch
// `apps/web/package.json`. What a connector is and what a widget is is said by
// `scripts/connectors-installed.cjs` (ADR 0081 and 0166).
const { installedNames } = require("./scripts/connectors-installed.cjs");

function readPackage(pkg) {
  if (pkg.name !== "@mixto/web") return pkg;
  const dependencies = { ...pkg.dependencies };
  for (const name of installedNames(__dirname)) dependencies[name] = "workspace:*";
  return { ...pkg, dependencies };
}

module.exports = { hooks: { readPackage } };

import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

/**
 * The repo packages the app carries are compiled with it: those it declares in its `package.json`
 * and the connectors `.pnpmfile.cjs` adds to it on install. All are linked in its
 * `node_modules/@mixto`, and the list comes from there: it is not repeated here, and adding a
 * connector does not require touching this file (ADR 0044, ADR 0081). The test widgets are always
 * linked (they are linked on install), but they only get into a build with
 * `MIXTO_BUILD_TEST_WIDGETS=1`: without it they are not named here, not even in the configuration
 * the build saves (ADR 0166).
 */
function repoPackages(): string[] {
  const root = resolve(process.cwd(), "..", "..");
  const { testWidgetsLeftOut } = createRequire(resolve(root, "package.json"))(
    "./scripts/connectors-installed.cjs",
  ) as { testWidgetsLeftOut: (root: string) => string[] };
  const leftOut = new Set(testWidgetsLeftOut(root));
  const linked = resolve(process.cwd(), "node_modules/@mixto");
  return readdirSync(linked)
    .map((name) => `@mixto/${name}`)
    .filter((name) => !leftOut.has(name))
    .sort();
}

const config: NextConfig = {
  output: "standalone",
  // The migrations travel with the app: in serverless mode it compares the database with them on
  // startup (ADR 0065). Only what the comparison reads: the `.sql` files and the journal, not the
  // schema snapshots.
  outputFileTracingIncludes: {
    "/**": ["../../packages/db/drizzle/*.sql", "../../packages/db/drizzle/meta/_journal.json"],
  },
  transpilePackages: repoPackages(),
  poweredByHeader: false,
  // The server image does not repeat type checking: CI already runs it, and repeating it takes the
  // build from 2.2 to 3.5 GB of memory (ADR 0260). Only the Dockerfile sets the variable.
  typescript: { ignoreBuildErrors: process.env.MIXTO_BUILD_SKIP_TYPECHECK === "1" },
};

export default withNextIntl(config);

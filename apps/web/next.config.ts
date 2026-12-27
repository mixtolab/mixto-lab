import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

/**
 * Los paquetes del repo que la app lleva se compilan con ella: los que declara en su `package.json`
 * y los conectores que le suma `.pnpmfile.cjs` al instalar. Todos quedan enlazados en su
 * `node_modules/@mixto`, y de ahí sale la lista: no se repite aquí, y sumar un conector no obliga
 * a tocar este archivo (ADR 0044, ADR 0081). Los widgets de prueba están enlazados siempre (se
 * enlazan al instalar), pero solo entran en un armado con `MIXTO_BUILD_TEST_WIDGETS=1`: sin ella no
 * se nombran aquí, ni siquiera en la configuración que guarda el armado (ADR 0166).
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
  // Las migraciones viajan con la app: en modo serverless compara la base con ellas al arrancar
  // (ADR 0065). Solo lo que lee la comparación: los `.sql` y el diario, no las fotos del esquema.
  outputFileTracingIncludes: {
    "/**": ["../../packages/db/drizzle/*.sql", "../../packages/db/drizzle/meta/_journal.json"],
  },
  transpilePackages: repoPackages(),
  poweredByHeader: false,
  // La imagen del servidor no repite la revisión de tipos: CI ya la corre, y repetirla lleva el
  // armado de 2,2 a 3,5 GB de memoria (ADR 0260). Solo el Dockerfile pone la variable.
  typescript: { ignoreBuildErrors: process.env.MIXTO_BUILD_SKIP_TYPECHECK === "1" },
};

export default withNextIntl(config);

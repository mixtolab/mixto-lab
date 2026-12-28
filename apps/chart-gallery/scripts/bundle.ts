import { resolveStoredTheme, themeDocument } from "@mixto/core";
import { type BuildOptions, build } from "esbuild";
import { ROOT } from "./paths";

/** La misma configuración para el sitio y para medir el peso. */
export function browserBuild(options: BuildOptions) {
  // El tema de fábrica pasa por su documento con versión, igual que uno guardado.
  const theme = resolveStoredTheme(themeDocument.parse(themeDocument.serialize({})).value);
  return build({
    absWorkingDir: ROOT,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "none",
    define: {
      __FACTORY_THEME__: JSON.stringify(theme),
      "process.env.NODE_ENV": '"production"',
    },
    ...options,
  });
}

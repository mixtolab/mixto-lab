import { resolveStoredTheme, themeDocument } from "@mixto/core";
import { type BuildOptions, build } from "esbuild";
import { ROOT } from "./paths";

/** The same configuration for the site and for measuring the weight. */
export function browserBuild(options: BuildOptions) {
  // The factory theme goes through its versioned document, the same as a saved one.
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

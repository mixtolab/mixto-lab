import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { pages } from "./pages";
import { ROOT } from "./root";

const HERE = join(ROOT, "apps/site");

/** What the repo already has, and the name the site gives it. */
const TAKEN: [from: string, to: string][] = [
  ["apps/web/src/fonts/geist", "fonts"],
  ["docs/images/agent-dark.webp", "images/agent-dark.webp"],
  ["docs/images/agent-light.webp", "images/agent-light.webp"],
  ["docs/brand/logo/png/favicon-32.png", "images/favicon-32.png"],
  ["docs/brand/logo/png/apple-touch-icon-180.png", "images/apple-touch-icon.png"],
  ["docs/brand/logo/png/link-preview-1200x630.png", "images/link-preview.png"],
];

/**
 * Writes the site in `out`: plain files that any host of static pages can serve. Each page comes out
 * once per language, from the same template.
 */
export async function buildSite(out: string): Promise<void> {
  await rm(out, { recursive: true, force: true });
  await cp(join(HERE, "public"), out, { recursive: true });
  for (const [from, to] of TAKEN) {
    await cp(join(ROOT, from), join(out, to), { recursive: true });
  }
  await build({
    entryPoints: [join(HERE, "src/site.css"), join(HERE, "src/light.ts")],
    bundle: true,
    minify: true,
    splitting: true,
    format: "esm",
    target: ["es2022", "safari16"],
    external: ["/fonts/*"],
    outdir: out,
  });
  for (const { path, html } of pages()) {
    const file = join(out, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, html);
  }
}

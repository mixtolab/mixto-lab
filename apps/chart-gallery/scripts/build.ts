/** Builds the gallery as a static site in `dist/site/`: it is opened with its `index.html`. */
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { browserBuild } from "./bundle";
import { ROOT, SITE } from "./paths";

// The captures are kept: another command builds them.
for (const file of ["index.html", "styles.css", "gallery.js", "bench.js", "bench.html"]) {
  rmSync(join(SITE, file), { force: true });
}
mkdirSync(SITE, { recursive: true });
await browserBuild({ entryPoints: ["src/page.ts"], outfile: join(SITE, "gallery.js") });
await browserBuild({ entryPoints: ["src/bench.ts"], outfile: join(SITE, "bench.js") });
for (const file of ["index.html", "bench.html", "styles.css"]) {
  copyFileSync(join(ROOT, "src", file), join(SITE, file));
}
console.log(`Sitio armado en ${SITE}`);

/** Arma la galería como sitio estático en `dist/site/`: se abre con su `index.html`. */
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { browserBuild } from "./bundle";
import { ROOT, SITE } from "./paths";

// Las capturas se conservan: las arma otro comando.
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

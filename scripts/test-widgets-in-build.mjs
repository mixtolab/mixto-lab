// Looks in a build of the app for any trace of the test widgets (`mixto.testOnly`, ADR
// 0166): in `.next` (the chunks, the browser's load map and the `.nft.json` traces) or in an
// image's folder. Without `MIXTO_BUILD_TEST_WIDGETS=1` there must be none. No build
// ever carries the walks' harnesses (`apps/web/e2e/`): the test image network (ADR
// 0212) carries a mark that starts the same (`mx-marca-prueba-origen-imagenes`), and this same
// check finds it if someone imports it from the app.
//
// Usage: node scripts/test-widgets-in-build.mjs <folder>
// It exits with 1 if it finds one, or if the folder does not look like a build (that way it does not pass green without
// having looked).
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

const { findWidgets } = createRequire(import.meta.url)("./connectors-installed.cjs");

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The mark every test widget writes in its component. */
export const TEST_WIDGET_MARK = "mx-marca-prueba-";

/**
 * What gives away a test widget: the mark of its component and the type of each one, which is in
 * the name of its package, in its folder and in the browser's load map.
 */
export function testWidgetMarks(root) {
  const types = findWidgets(root)
    .filter((widget) => widget.testOnly)
    .map((widget) => widget.type);
  return [TEST_WIDGET_MARK, ...types];
}

/**
 * The bundler's cache (`.next/cache`): it is not deployed (the image does not copy it and `standalone` does not
 * carry it) and keeps entries from earlier builds, so it does not say what this one brings.
 */
const TOOL_CACHE = "cache";

/** The files of `dir`, without following links (a link counts by its name). */
function* walk(dir, top = true) {
  for (const name of readdirSync(dir).sort()) {
    if (top && name === TOOL_CACHE) continue;
    const path = join(dir, name);
    const kind = lstatSync(path);
    if (kind.isDirectory()) yield* walk(path, false);
    else yield { path, link: kind.isSymbolicLink() };
  }
}

/**
 * Each file of `dir` that names one of `marks`, in its path or in its content. It throws if `dir` does not
 * look like a build of the app: it does not exist or has no browser chunks (`static/chunks/*.js`).
 */
export function findTestWidgets(dir, marks) {
  const base = resolve(dir);
  let files;
  try {
    files = [...walk(base)];
  } catch (error) {
    throw new Error(`${dir} could not be read: ${error instanceof Error ? error.message : error}`);
  }
  const chunks = files.filter(
    (f) => !f.link && f.path.endsWith(".js") && f.path.includes(`${sep}static${sep}chunks${sep}`),
  );
  if (chunks.length === 0) {
    throw new Error(`${dir} does not look like a build of the app: it has no static/chunks/*.js`);
  }
  const found = [];
  for (const file of files) {
    const where = relative(base, file.path).split(sep).join("/");
    const inPath = marks.filter((mark) => where.includes(mark));
    const inText = file.link ? [] : marks.filter((mark) => readFileSync(file.path).includes(mark));
    const hits = [...new Set([...inPath, ...inText])];
    if (hits.length > 0) found.push({ file: where, marks: hits });
  }
  return { files: files.length, found };
}

if (calledDirectly(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: node scripts/test-widgets-in-build.mjs <build folder>");
    process.exit(1);
  }
  try {
    const { files, found } = findTestWidgets(dir, testWidgetMarks(ROOT));
    if (found.length > 0) {
      console.error(
        `The build carries test widgets (it is built without MIXTO_BUILD_TEST_WIDGETS=1, ADR 0166):\n${found
          .map((f) => `  - ${f.file}: ${f.marks.join(", ")}`)
          .join("\n")}`,
      );
      process.exit(1);
    }
    console.log(`No test widgets: ${files} files looked at in ${dir}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

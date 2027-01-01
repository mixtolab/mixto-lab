// The tests of the web app that read every file of it: the rules that a change anywhere can break.
//
// Usage, from `apps/web`: pnpm exec vitest run $(node ../../scripts/whole-app-tests.mjs)
// A test is one of them if it goes through folders, or if one of its helpers does: a file it brings
// in that is only for tests (`test-*.ts`, or in a `testing/` folder). They are written from `apps/web`.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

const APP = join(dirname(fileURLToPath(import.meta.url)), "../apps/web");
const GOES_THROUGH = /\breaddir(?:Sync)?\b|\bglobSync\b/;
const TEST = /\.test\.tsx?$/;
const HELPER = /(?:^|\/)(?:testing\/|test-[^/]*$)/;
const BRINGS = /\bfrom\s+"(\.{1,2}\/[^"]+)"/g;

/** Of the files, by their path and with their text, the tests that read the whole app. */
export function wholeAppTests(files) {
  const reads = (path, seen = new Set()) => {
    const text = files.get(path);
    if (text === undefined || seen.has(path)) return false;
    seen.add(path);
    if (GOES_THROUGH.test(text)) return true;
    return [...text.matchAll(BRINGS)].some(([, written]) => {
      const at = posix.join(posix.dirname(path), written);
      return [at, `${at}.ts`, `${at}.tsx`].some((one) => HELPER.test(one) && reads(one, seen));
    });
  };
  return [...files.keys()].filter((path) => TEST.test(path) && reads(path)).sort();
}

/** The code of the web app. */
export function appFiles(root = APP) {
  return new Map(
    readdirSync(join(root, "src"), { recursive: true, withFileTypes: true })
      .filter((one) => one.isFile() && /\.tsx?$/.test(one.name))
      .map((one) => {
        const full = join(one.parentPath, one.name);
        return [full.slice(root.length + 1).replaceAll("\\", "/"), readFileSync(full, "utf8")];
      }),
  );
}

if (calledDirectly(import.meta.url)) {
  const found = wholeAppTests(appFiles());
  if (found.length === 0) {
    console.error("No test reads the whole app: this command no longer knows how to look.");
    process.exit(1);
  }
  console.log(found.join("\n"));
}

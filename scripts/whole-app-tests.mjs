// The tests of the web app that read every file of it: the rules that a change anywhere can break.
//
// Usage, from `apps/web`: pnpm exec vitest run $(node ../../scripts/whole-app-tests.mjs)
// A test is one of them if it goes through folders, or if one of its helpers does: a file it brings
// in that is only for tests (`test-*.ts`, or in a `testing/` folder). They are written from `apps/web`.
//
// The rules of a package that read the others are in neither: `--packages` runs them, from anywhere.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const APP = join(ROOT, "apps/web");
const GOES_THROUGH = /\breaddir(?:Sync)?\b|\bglobSync\b/;
const TEST = /\.test\.tsx?$/;
const HELPER = /(?:^|\/)(?:testing\/|test-[^/]*$)/;
const BRINGS = /\bfrom\s+"(\.{1,2}\/[^"]+)"/g;
const POINTS_AT = /\bnew URL\(\s*"(\.\.\/[^"]*)",\s*import\.meta\.url/g;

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

/** Of the files of the packages, the tests that go through folders that are not of their package. */
export const packageTests = (files) =>
  [...files]
    .filter(([path, text]) => {
      if (!TEST.test(path) || !GOES_THROUGH.test(text)) return false;
      const own = `${path.split("/").slice(0, 2).join("/")}/`;
      return [...text.matchAll(POINTS_AT)].some(
        ([, to]) => !`${posix.join(posix.dirname(path), to)}/`.startsWith(own),
      );
    })
    .map(([path]) => path)
    .sort();

/** The code in the `src` of a folder, by its path from `root`. */
const codeOf = (folder, root) =>
  readdirSync(join(folder, "src"), { recursive: true, withFileTypes: true })
    .filter((one) => one.isFile() && /\.tsx?$/.test(one.name))
    .map((one) => {
      const full = join(one.parentPath, one.name);
      return [full.slice(root.length + 1).replaceAll("\\", "/"), readFileSync(full, "utf8")];
    });

/** The code of the web app. */
export const appFiles = (root = APP) => new Map(codeOf(root, root));

/** The code of every package. */
export const packageFiles = (root = ROOT) =>
  new Map(
    readdirSync(join(root, "packages"))
      .filter((name) => existsSync(join(root, "packages", name, "src")))
      .flatMap((name) => codeOf(join(root, "packages", name), root)),
  );

/** Runs each one in its package. It goes on after one fails: all of them are wanted. */
function runInPackages(paths) {
  const failed = paths.filter((path) => {
    const [, name, ...rest] = path.split("/");
    const args = ["exec", "vitest", "run", rest.join("/")];
    return (
      spawnSync("pnpm", args, { cwd: join(ROOT, "packages", name), stdio: "inherit" }).status !== 0
    );
  });
  for (const path of failed) console.error(`Failed: ${path}`);
  return failed.length === 0;
}

if (calledDirectly(import.meta.url)) {
  const inPackages = process.argv.includes("--packages");
  const found = inPackages ? packageTests(packageFiles()) : wholeAppTests(appFiles());
  if (found.length === 0) {
    console.error("No test reads the whole app: this command no longer knows how to look.");
    process.exit(1);
  }
  if (!inPackages) console.log(found.join("\n"));
  else if (!runInPackages(found)) process.exit(1);
}

// Which files are on "the test side". The gate takes them from main when it runs main's tests
// against the PR's code (ADR 0119). This list lives in the script, which comes from main's copy: a
// PR cannot shrink it to hide a helper.

/** The tests themselves: what vitest, Playwright and node:test run. */
const TEST_PATTERNS = [/\.(test|spec)\.[cm]?[jt]sx?$/];

/** What the tests use in order to run: helpers, conformance suites, end-to-end tests and their setup. */
const SUPPORT_PATTERNS = [
  /(^|\/)testing\//,
  /(^|\/)conformance\//,
  /(^|\/)e2e\//,
  /(^|\/)__tests__\//,
  /(^|\/)fixtures\//,
  /(^|\/)test-[^/]+\.[cm]?[jt]s$/,
  // Vitest loads `vite.config.*` if the package has no `vitest.config.*`: it is its setup all the same.
  /(^|\/)(vitest|vite|playwright)\.config\.[cm]?[jt]s$/,
];

/** A test (not a helper). */
export function isTestFile(filePath) {
  return TEST_PATTERNS.some((pattern) => pattern.test(filePath));
}

/** A test or something the tests use. */
export function isTestSide(filePath) {
  return isTestFile(filePath) || SUPPORT_PATTERNS.some((pattern) => pattern.test(filePath));
}

/** A vitest configuration file: its own or, if missing, vite's, which vitest also reads. */
export function isVitestConfig(filePath) {
  return /(^|\/)(vitest|vite)\.config\.[cm]?[jt]s$/.test(filePath);
}

/** A Playwright end-to-end test. */
export function isWalk(filePath) {
  return /(^|\/)e2e\/.*\.spec\.[cm]?[jt]sx?$/.test(filePath);
}

/** A node:test test of the scripts or the deployment. */
export function isNodeTest(filePath) {
  return /^(scripts|deploy)\/[^/]+\.test\.mjs$/.test(filePath);
}

/**
 * Where the workspace packages live: each direct folder of one of these is one
 * (`pnpm-workspace.yaml` says `apps/*` and `packages/*`; a test compares the two lists).
 */
export const PACKAGE_ROOTS = ["apps", "packages"];

/** The package folder (`apps/<x>` or `packages/<x>`) of a path, or null if it falls in none. */
export function packageFolder(filePath) {
  const parts = filePath.split("/");
  if (parts.length < 3 || !PACKAGE_ROOTS.includes(parts[0])) return null;
  return `${parts[0]}/${parts[1]}`;
}

/**
 * The package folders the PR has and of which main does not have a single file. It goes by folder
 * and not by name or by having vitest: a widget, a connector or any new package counts the same,
 * with or without `package.json`. Nothing of theirs can be run from main's tree.
 */
export function packagesNotOnMain(mainFiles, prFiles) {
  const onMain = new Set();
  for (const filePath of mainFiles) {
    const folder = packageFolder(filePath);
    if (folder !== null) onMain.add(folder);
  }
  const newOnes = new Set();
  for (const filePath of prFiles) {
    const folder = packageFolder(filePath);
    if (folder !== null && !onMain.has(folder)) newOnes.add(folder);
  }
  return newOnes;
}

/** The package (folder with its own `package.json`) a path belongs to, or null. */
export function packageOf(filePath, packages) {
  let best = null;
  for (const pkg of packages) {
    if (filePath.startsWith(`${pkg}/`) && (best === null || pkg.length > best.length)) {
      best = pkg;
    }
  }
  return best;
}

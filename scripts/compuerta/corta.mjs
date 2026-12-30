// The short check (ADR 0327): the gate, run before pushing, over what the PR changes. It is the same
// script with the same rules; only the first run (P) is smaller. It asks only for the services of
// the tests it runs. It is never the gate's verdict: CI runs the whole gate.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { checkServices, LIST_VARIABLE, SERVICIOS } from "./servicios.mjs";

export const SHORT_FLAG = "--short";

/** The tests of the gate itself: slow, and about nothing outside `scripts/compuerta`. */
export const isGateTest = (filePath) => /^scripts\/compuerta[^/]*\.test\.mjs$/.test(filePath);

const BUG_FIRST =
  "POSSIBLE BUG: look at your code first, and declare it only if the new behaviour is on purpose.";
export const POSSIBLE_BUG = {
  "cambia-conducta": BUG_FIRST,
  "cambia-conducta-archivo": BUG_FIRST,
};

export const NOT_LOOKED_AT = [
  "Not looked at, and CI does: the tests the PR does not change, also those of the packages that",
  "depend on what it changes (only the repository's `node:test` guards ran, and main's tests where the",
  "PR changes a test, a helper or a vitest setup); the end-to-end tests, which no gate runs; and how",
  "any of this behaves on a CI machine.",
].join("\n");

/** How a test file, or a helper of its own, shows that it uses a service. */
const USES = {
  postgres: /createTestDatabase|testDatabaseAdminUrl|@mixto\/db\/testing/,
  s3: /S3_TEST_VARIABLES|exigirS3/,
  pg17: /PG17_TEST_VARIABLES/,
};

function usedBy(text) {
  return Object.entries(SERVICIOS)
    .filter(
      ([name, variables]) =>
        USES[name]?.test(text) ||
        variables.some((variable) => text.includes(variable)) ||
        new RegExp(`(serviceSuite|checkService)\\(\\s*["']${name}["']`).test(text),
    )
    .map(([name]) => name);
}

/** The relative imports of a file that exist on disk. */
function ownImports(filePath, text) {
  const found = [];
  for (const [, specifier] of text.matchAll(/(?:from|import\()\s*["'](\.{1,2}\/[^"']+)["']/g)) {
    const base = resolve(dirname(filePath), specifier);
    const file = ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts"]
      .map((end) => base + end)
      .find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
    // Only helpers: the product's own code says which service it talks to, not that a test needs it.
    if (file !== undefined && /(\/testing\/|\/test-|\.test\.)/.test(file)) found.push(file);
  }
  return found;
}

export function servicesUsedBy(files) {
  const needed = new Set();
  const seen = new Set();
  const pending = files.filter((file) => existsSync(file));
  while (pending.length > 0) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    for (const name of usedBy(text)) needed.add(name);
    pending.push(...ownImports(file, text));
  }
  return needed;
}

/**
 * Leaves `env` so that nothing is skipped in silence: every service is demanded, and one that does
 * not answer loses its variables, so that a test that uses it fails saying so. Returns the reasons
 * not to start: the services that these files use and are not there.
 */
export async function prepareServices(env, files) {
  env[LIST_VARIABLE] = Object.keys(SERVICIOS).join(",");
  const needed = servicesUsedBy(files);
  const lacking = [];
  for (const [name, variables] of Object.entries(SERVICIOS)) {
    const errors = await checkServices(env, { only: new Set([name]) });
    if (errors.length === 0) continue;
    if (needed.has(name)) lacking.push(...errors);
    for (const variable of variables) delete env[variable];
  }
  if (lacking.length > 0) {
    lacking.push(
      "Start them (`docker compose -f .github/test-services.yaml up -d --wait <names>`) and export " +
        "their variables as `.github/workflows/ci.yml` does. Nothing ran.",
    );
  }
  return lacking;
}

/** A failure that names a variable that is not there is a missing service, not a behaviour. */
export function missingFromRun(env, failures) {
  const names = new Set();
  for (const [name, variables] of Object.entries(SERVICIOS)) {
    const absent = variables.filter((variable) => (env[variable] ?? "") === "");
    if (failures.some((f) => absent.some((variable) => f.message.includes(variable)))) {
      names.add(name);
    }
  }
  return [...names].map(
    (name) =>
      `Service ${name} is missing and a test that ran uses it: start it and run again. ` +
      "What failed for that is not something to declare.",
  );
}

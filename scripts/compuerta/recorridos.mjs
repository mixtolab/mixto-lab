// The Playwright end-to-end tests: the gate does not run them (they need the app built, fixed ports
// and a turn), but it does list them and compare them with main's: none can disappear silently
// (ADR 0119). What gets skipped is stopped by the text rules and the required services.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { list } from "./arboles.mjs";
import { previousSteps, runCommand, setting } from "./ejecutar.mjs";
import { isWalk } from "./lado-de-pruebas.mjs";

export const WEB_FOLDER = "apps/web";

/** The identifiers of a tree's end-to-end tests, or null if it has no Playwright. */
export async function listWalks(tree, env) {
  const folder = join(tree, WEB_FOLDER);
  if (!existsSync(join(folder, "playwright.config.ts"))) {
    const looseOnes = list(tree).filter(isWalk);
    if (looseOnes.length === 0) return { ids: null, problem: null };
    return {
      ids: new Set(),
      problem: `There are end-to-end tests (${looseOnes[0]}${looseOnes.length > 1 ? ` and ${looseOnes.length - 1} more` : ""}) and ${WEB_FOLDER}/playwright.config.ts is missing, which is what lists them`,
    };
  }
  const previous = await previousSteps(tree, WEB_FOLDER, env);
  if (previous !== null) return { ids: new Set(), problem: previous };
  const binaryPath = setting(
    "COMPUERTA_PLAYWRIGHT",
    join(folder, "node_modules", ".bin", "playwright"),
  );
  const r = await runCommand(binaryPath, ["test", "--list", "--reporter=json"], {
    cwd: folder,
    env: { ...env, PLAYWRIGHT_JSON_OUTPUT_NAME: "" },
    limitMs: 5 * 60 * 1000,
  });
  let report;
  try {
    report = JSON.parse(r.output.slice(r.output.indexOf("{")));
  } catch {
    return {
      ids: new Set(),
      problem: `Could not list the end-to-end tests:\n${r.output.slice(-1000)}`,
    };
  }
  const errors = (report.errors ?? []).map((e) => e.message ?? String(e)).join("\n");
  const ids = new Set();
  const traverse = (suite, titles) => {
    for (const testItem of suite.specs ?? []) {
      ids.add(`${WEB_FOLDER}/e2e/${testItem.file} :: ${[...titles, testItem.title].join(" > ")}`);
    }
    for (const childSuite of suite.suites ?? [])
      traverse(childSuite, [...titles, childSuite.title]);
  };
  for (const suite of report.suites ?? []) traverse(suite, []);
  // A tree with a Playwright configuration and no test listed is an error, not an empty list.
  if (ids.size === 0) {
    return {
      ids,
      problem: `The list of end-to-end tests came out empty in ${tree}:\n${errors || r.output.slice(-800)}`,
    };
  }
  // With a load error (or a bad exit without saying which), the list may be missing tests.
  if (errors !== "" || r.code !== 0) {
    return {
      ids,
      problem: `The list of end-to-end tests cannot be taken as complete in ${tree} (exited with ${r.code}):\n${errors || r.output.slice(-800)}`,
    };
  }
  return { ids, problem: null };
}

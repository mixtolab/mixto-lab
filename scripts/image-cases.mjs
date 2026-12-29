// The cases the server-mode image test runs for each connector.
//
// Each connector brings its own in its folder, outside `src/` (it is not product code):
//
//   packages/connector-<id>/imagen/caso.mjs             mandatory
//   packages/connector-<id>/imagen/caso-<other>.mjs     one for each further connector of the same package
//   packages/connector-<id>/imagen/fuente-simulada.mjs  only if the source does not run in the test
//
// If the source is a server that does run in a container, the case declares it by exporting
// `servicio` (`{ imagen, entorno?, listo }`) and the test brings it up in its network.
//
// Which connectors there are is said by `scripts/connectors-installed.cjs`, the same rule that builds the
// app's registry (ADR 0081): there is no list of connectors here. `deploy/server/` only
// runs what this loader hands it. The guide (`docs/connectors/guide.md`) says what a case has to
// test.
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const { findConnectors } = createRequire(import.meta.url)("./connectors-installed.cjs");

/** Where a connector's case lives, relative to its folder. */
export const CASE_FILE = "imagen/caso.mjs";
/** The cases of the other connectors of a package that brings several (ADR 0233). */
const OTHER_CASE = /^caso-[a-z0-9-]+\.mjs$/;
/** Where its simulated source lives (optional), relative to its folder. */
export const SOURCE_FILE = "imagen/fuente-simulada.mjs";

/** Why the `servicio` a case declares does not work, or `undefined` if it works or declares none. */
function serviceProblem(service) {
  if (service === undefined) return undefined;
  if (typeof service !== "object" || service === null) return "it has to be an object";
  const { imagen: image, entorno: environment = {}, listo: isReady } = service;
  if (typeof image !== "string" || !/:[\w.-]+$/.test(image) || image.endsWith(":latest")) {
    return "`imagen` has to be an image with a fixed tag";
  }
  const texts = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");
  if (!texts(isReady) || isReady.length === 0) {
    return "`listo` has to be the command (a list of texts) that succeeds once it is already serving";
  }
  if (
    typeof environment !== "object" ||
    environment === null ||
    !texts(Object.values(environment))
  ) {
    return "`entorno` has to be an object of texts";
  }
  return undefined;
}

/**
 * The cases of all the connectors of `root`, in the order of `findConnectors` (and within a
 * package, `caso.mjs` first). Each one:
 * `{ name, dir, connectorId, run, testCase, source, service }` (`source` is the absolute path or `null`;
 * `service`, what the case declares or `null`).
 *
 * It throws an error listing **all** the problems, with the connector's name in each: a
 * connector without a case, a case that does not export `connectorId` and `run`, or two connectors with the same
 * `connectorId`. An installed connector without a case is never skipped silently.
 */
export async function loadCases(root) {
  const connectors = findConnectors(root);
  const cases = [];
  const problems = [];
  for (const connector of connectors) {
    const where = connector.dir;
    if (!existsSync(join(root, where, CASE_FILE))) {
      problems.push(
        `${connector.name}: it does not bring its image case; ${where}/${CASE_FILE} is missing (the guide says what it has to test)`,
      );
      continue;
    }
    const others = readdirSync(join(root, where, "imagen"))
      .filter((name) => OTHER_CASE.test(name))
      .sort()
      .map((name) => `imagen/${name}`);
    const source = join(root, where, SOURCE_FILE);
    for (const file of [CASE_FILE, ...others]) {
      const testCase = join(root, where, file);
      let module;
      try {
        module = await import(pathToFileURL(testCase).href);
      } catch (error) {
        problems.push(
          `${connector.name}: ${where}/${file} cannot be loaded (${error instanceof Error ? error.message : String(error)})`,
        );
        continue;
      }
      if (typeof module.connectorId !== "string" || module.connectorId === "") {
        problems.push(
          `${connector.name}: ${where}/${file} has to export \`connectorId\`, the id of the connector's manifest`,
        );
        continue;
      }
      if (typeof module.run !== "function") {
        problems.push(`${connector.name}: ${where}/${file} has to export the \`run\` function`);
        continue;
      }
      const invalid = serviceProblem(module.servicio);
      if (invalid) {
        problems.push(`${connector.name}: ${where}/${file}, en \`servicio\`: ${invalid}`);
        continue;
      }
      cases.push({
        name: connector.name,
        dir: connector.dir,
        connectorId: module.connectorId,
        run: module.run,
        testCase,
        source: existsSync(source) ? source : null,
        service: module.servicio ?? null,
      });
    }
  }
  const owners = new Map();
  for (const item of cases) {
    const other = owners.get(item.connectorId);
    if (other) {
      problems.push(
        `${item.name} and ${other} declare the same connectorId "${item.connectorId}" in their case`,
      );
    } else {
      owners.set(item.connectorId, item.name);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Badly built image cases:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
  return cases;
}

/**
 * Compares the connectors the image announces with the cases. Returns the problems (empty if
 * they match): a connector of the image without a case, or a case of a connector the image does not bring.
 */
export function compareWithImage(cases, installedIds) {
  const withCase = new Set(cases.map((item) => item.connectorId));
  const installed = new Set(installedIds);
  const problems = [];
  for (const id of [...installed].sort()) {
    if (!withCase.has(id))
      problems.push(`the image brings the connector "${id}" and it has no case`);
  }
  for (const item of cases) {
    if (!installed.has(item.connectorId)) {
      problems.push(
        `${item.name} has a case for "${item.connectorId}" and the image does not announce that connector`,
      );
    }
  }
  return problems;
}

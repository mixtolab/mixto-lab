import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { compareWithImage, loadCases } from "./image-cases.mjs";

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const CASE_FILE = (id) =>
  `export const connectorId = ${JSON.stringify(id)};\nexport async function run() {}\n`;

/**
 * A minimal repo. `connectorList`: `{ folder: { testCase?: text, source?: text } }`; each folder is a
 * valid connector (its package id comes from the folder).
 */
function repo(connectorList) {
  const root = mkdtempSync(join(tmpdir(), "image-cases-"));
  roots.push(root);
  mkdirSync(join(root, "packages"));
  const write = (filePath, text) => {
    mkdirSync(dirname(join(root, filePath)), { recursive: true });
    writeFileSync(join(root, filePath), text);
  };
  for (const [dir, { testCase, source }] of Object.entries(connectorList)) {
    write(`packages/${dir}/src/index.ts`, "export {};\n");
    write(
      `packages/${dir}/package.json`,
      JSON.stringify({
        name: `@mixto/${dir}`,
        exports: { ".": "./src/index.ts" },
        mixto: { factory: "createOneConnector" },
      }),
    );
    if (testCase !== undefined) write(`packages/${dir}/imagen/caso.mjs`, testCase);
    if (source !== undefined) write(`packages/${dir}/imagen/fuente-simulada.mjs`, source);
  }
  return root;
}

describe("loadCases", () => {
  test("discovers each connector's case, and its simulated source if it brings one", async () => {
    const root = repo({
      "connector-one": { testCase: CASE_FILE("one") },
      "connector-two": {
        testCase: CASE_FILE("two-id"),
        source: "export default async () => false;\n",
      },
    });
    const cases = await loadCases(root);
    assert.deepEqual(
      cases.map((c) => [c.name, c.connectorId, c.source !== null]),
      [
        ["@mixto/connector-one", "one", false],
        ["@mixto/connector-two", "two-id", true],
      ],
    );
    assert.equal(typeof cases[0].run, "function");
  });

  test("a package with several connectors brings a case for each", async () => {
    const root = repo({ "connector-one": { testCase: CASE_FILE("one") } });
    writeFileSync(join(root, "packages/connector-one/imagen/caso-other.mjs"), CASE_FILE("other"));
    // A file that is not a case is not loaded.
    writeFileSync(join(root, "packages/connector-one/imagen/helpers.mjs"), "throw new Error();\n");
    const cases = await loadCases(root);
    assert.deepEqual(
      cases.map((c) => [c.name, c.connectorId]),
      [
        ["@mixto/connector-one", "one"],
        ["@mixto/connector-one", "other"],
      ],
    );
  });

  test("an installed connector without a case fails and is named", async () => {
    const root = repo({
      "connector-one": { testCase: CASE_FILE("one") },
      "connector-no-case": {},
    });
    await assert.rejects(
      () => loadCases(root),
      (error) => {
        assert.match(error.message, /@mixto\/connector-no-case/);
        assert.match(error.message, /packages\/connector-no-case\/imagen\/caso\.mjs/);
        assert.doesNotMatch(error.message, /connector-one/);
        return true;
      },
    );
  });

  test("lists all the problems together, not only the first", async () => {
    const root = repo({
      "connector-a": {},
      "connector-b": { testCase: "export const run = () => {};\n" },
      "connector-c": { testCase: 'export const connectorId = "c";\n' },
      "connector-d": { testCase: "this is not javascript {{\n" },
    });
    await assert.rejects(
      () => loadCases(root),
      (error) => {
        for (const name of ["connector-a", "connector-b", "connector-c", "connector-d"]) {
          assert.match(error.message, new RegExp(`@mixto/${name}`));
        }
        assert.match(error.message, /connectorId/);
        assert.match(error.message, /`run`/);
        return true;
      },
    );
  });

  test("two connectors with the same connectorId fail and both are named", async () => {
    const root = repo({
      "connector-a": { testCase: CASE_FILE("same") },
      "connector-b": { testCase: CASE_FILE("same") },
    });
    await assert.rejects(
      () => loadCases(root),
      /connector-[ab] and @mixto\/connector-[ab] declare the same connectorId "same"/,
    );
  });

  test("hands over the server a case declares, and rejects a badly declared one", async () => {
    const withService = (service) => `${CASE_FILE("one")}export const servicio = ${service};\n`;
    const good = repo({
      "connector-one": {
        testCase: withService('{ imagen: "base:8.4", entorno: { KEY: "x" }, listo: ["ping"] }'),
      },
      "connector-two": { testCase: CASE_FILE("two") },
    });
    assert.deepEqual(
      (await loadCases(good)).map((c) => c.service?.imagen ?? null),
      ["base:8.4", null],
    );
    for (const [service, reason] of [
      ['{ imagen: "base", listo: ["ping"] }', /fixed tag/],
      ['{ imagen: "base:latest", listo: ["ping"] }', /fixed tag/],
      ['{ imagen: "base:8.4" }', /`listo`/],
      ['{ imagen: "base:8.4", listo: ["ping"], entorno: { N: 1 } }', /`entorno`/],
      ['"base:8.4"', /object/],
    ]) {
      const badOne = repo({ "connector-one": { testCase: withService(service) } });
      await assert.rejects(() => loadCases(badOne), reason);
    }
  });

  test("the template is not an installed connector: it needs no case", async () => {
    const root = repo({ "connector-one": { testCase: CASE_FILE("one") } });
    mkdirSync(join(root, "packages/connector-plantilla"));
    writeFileSync(
      join(root, "packages/connector-plantilla/package.json"),
      JSON.stringify({ name: "@mixto/connector-plantilla", mixto: { template: true } }),
    );
    assert.equal((await loadCases(root)).length, 1);
  });

  test("discovers a new connector without anyone adding it to a list", async () => {
    const root = repo({ "connector-one": { testCase: CASE_FILE("one") } });
    assert.equal((await loadCases(root)).length, 1);
    const newOne = repo({
      "connector-one": { testCase: CASE_FILE("one") },
      "connector-sheets": { testCase: CASE_FILE("sheets") },
    });
    assert.deepEqual(
      (await loadCases(newOne)).map((c) => c.connectorId),
      ["one", "sheets"],
    );
  });

  test("all the cases of this repo load", async () => {
    const root = new URL("..", import.meta.url).pathname;
    const cases = await loadCases(root);
    assert.ok(cases.length >= 4);
    for (const testCase of cases) assert.equal(typeof testCase.run, "function", testCase.name);
  });
});

describe("compareWithImage", () => {
  const cases = [
    { name: "@mixto/connector-one", connectorId: "one" },
    { name: "@mixto/connector-two", connectorId: "two" },
  ];

  test("it matches: no problems", () => {
    assert.deepEqual(compareWithImage(cases, ["two", "one"]), []);
  });

  test("a connector of the image without a case", () => {
    assert.deepEqual(compareWithImage(cases, ["one", "two", "three"]), [
      'the image brings the connector "three" and it has no case',
    ]);
  });

  test("a case of a connector the image does not announce", () => {
    const problems = compareWithImage(cases, ["one"]);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /@mixto\/connector-two .* "two"/);
  });
});

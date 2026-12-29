import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scaffold, TEMPLATE_DIR } from "./new-connector.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));

/** A minimal repo with only the template, so as not to write in the real one. */
function fakeRepo() {
  const root = mkdtempSync(join(tmpdir(), "nuevo-conector-"));
  mkdirSync(join(root, "packages"), { recursive: true });
  cpSync(join(REPO, TEMPLATE_DIR), join(root, TEMPLATE_DIR), {
    recursive: true,
    filter: (source) => !source.includes("node_modules"),
  });
  return root;
}

test("creates the connector folder with its names and no leftovers of the template", () => {
  const root = fakeRepo();
  try {
    const created = scaffold(root, "cloud-sheets");
    assert.ok(created.includes("packages/connector-cloud-sheets/package.json"));
    assert.ok(created.includes("packages/connector-cloud-sheets/src/driver.ts"));
    // The creation test and the switched-off cache stay in the template.
    assert.ok(created.every((file) => !file.includes("verificacion")));
    assert.ok(created.every((file) => !file.endsWith("turbo.json")));
    const read = (name) =>
      readFileSync(join(root, "packages/connector-cloud-sheets", name), "utf8");
    const pkg = JSON.parse(read("package.json"));
    assert.equal(pkg.name, "@mixto/connector-cloud-sheets");
    assert.equal(pkg.mixto.conformance, "src/testing/harness.ts#cloudSheetsHarness");
    assert.match(read("src/manifest.ts"), /id: "cloud-sheets"/);
    assert.match(read("src/manifest.ts"), /CLOUD_SHEETS_MANIFEST/);
    assert.match(read("src/connector.ts"), /createCloudSheetsConnector/);
    assert.doesNotMatch(read("vitest.config.ts"), /verificacion/);
    // The template's types check `verificacion/`; the new connector's, only `src`.
    assert.deepEqual(JSON.parse(read("tsconfig.json")).include, ["src"]);
    assert.match(read("vitest.config.ts"), /environment: "node"/);
    for (const file of created) {
      const text = readFileSync(join(root, file), "utf8");
      assert.doesNotMatch(text, /connector-plantilla|createPlantilla|plantillaHarness|PLANTILLA_/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects a bad id, the template's one and a folder that already exists", () => {
  const root = fakeRepo();
  try {
    for (const bad of ["", "Uppercase", "with space", "1number", "hyphen-", "a--b", "../x"]) {
      assert.throws(() => scaffold(root, bad), /does not work as an id/, bad);
    }
    assert.throws(() => scaffold(root, "plantilla"), /template itself/);
    scaffold(root, "one");
    assert.throws(() => scaffold(root, "one"), /already exists/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

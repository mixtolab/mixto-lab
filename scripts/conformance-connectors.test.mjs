import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { discoverHarnesses } from "./conformance-connectors.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));

test("the repo: each connector declares its harness and is discovered on its own", () => {
  const { found, problems } = discoverHarnesses(REPO);
  assert.deepEqual(problems, []);
  const targets = found.map((h) => h.target);
  for (const dir of ["postgres", "bigquery", "api", "files", "plantilla"]) {
    assert.ok(
      targets.some((t) => t.startsWith(`packages/connector-${dir}/src/testing/harness.ts#`)),
      dir,
    );
  }
  assert.equal(targets.filter((t) => t.includes("memory-harness.ts#")).length, 3);
});

test("a connector with no declared harness, or with one that does not exist, is a problem", () => {
  const root = mkdtempSync(join(tmpdir(), "conformidad-"));
  try {
    const make = (name, pkg, files = []) => {
      mkdirSync(join(root, "packages", name, "src/testing"), { recursive: true });
      writeFileSync(join(root, "packages", name, "package.json"), JSON.stringify(pkg));
      for (const file of files) writeFileSync(join(root, "packages", name, file), "");
    };
    make("connector-a", { name: "a", mixto: { conformance: "src/testing/harness.ts#aHarness" } }, [
      "src/testing/harness.ts",
    ]);
    make("connector-b", { name: "b" });
    make("connector-c", { name: "c", mixto: { conformance: "src/testing/no-esta.ts#cHarness" } });
    make("query", { name: "query" });
    const { found, problems } = discoverHarnesses(root);
    assert.ok(
      found.some((h) => h.target === "packages/connector-a/src/testing/harness.ts#aHarness"),
    );
    assert.equal(problems.length, 2);
    assert.match(problems.join("\n"), /connector-b.*mixto\.conformance/);
    assert.match(problems.join("\n"), /connector-c.*does not exist/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an argument that matches no connector makes the command fail", () => {
  const run = (...args) =>
    spawnSync(
      "node",
      [fileURLToPath(new URL("./conformance-connectors.mjs", import.meta.url)), ...args],
      {
        encoding: "utf8",
      },
    );
  const result = run("connector-that-does-not-exist");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /connector-that-does-not-exist/);
});

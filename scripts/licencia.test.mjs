import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** El repo es Apache-2.0: un paquete nuevo que no lo declare se publicaría sin licencia. */
test("cada package.json del repo declara la licencia Apache-2.0", () => {
  const files = execFileSync("git", ["ls-files", "-z", "package.json", "*/package.json"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  assert.ok(files.length > 1, "no se encontraron los paquetes");
  const sin = files.filter(
    (file) => JSON.parse(readFileSync(`${ROOT}/${file}`, "utf8")).license !== "Apache-2.0",
  );
  assert.deepEqual(sin, []);
});

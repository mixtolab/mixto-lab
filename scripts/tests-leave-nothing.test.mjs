// Tests leave nothing on the disk of whoever runs them (ADR 0235).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (filePath) => readFileSync(new URL(`../${filePath}`, import.meta.url), "utf8");

describe("tests leave no leftovers", () => {
  // The `tsx` command kills the process it runs if it does not answer a shutdown notice in 30 ms: with the
  // machine loaded, `serve.ts` did not get to delete its temporary folders.
  it("nothing launches `serve.ts` with the `tsx` command", () => {
    for (const filePath of ["apps/web/playwright.config.ts", "apps/web/e2e/medir-vara.ts"]) {
      const source = read(filePath);
      assert.match(source, /--import(",\s*"| )tsx(",\s*"| )e2e\/serve\.ts/, filePath);
      assert.doesNotMatch(source, /exec(",\s*"| )tsx/, filePath);
    }
  });

  // Without `-v`, deleting a Postgres container leaves its data volume loose.
  it("the image test deletes its containers with their volumes", () => {
    const source = read("deploy/server/image-connectors.test.mjs");
    const removed = source.match(/\[\s*"rm",[^\]]*\]/g) ?? [];
    assert.ok(removed.length >= 2);
    for (const deleted of removed) assert.match(deleted, /"-v"/);
  });
});

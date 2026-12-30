// The repository's files come out with LF line endings on every machine, whatever conversion it
// has (`core.autocrlf`). With CRLF, the scripts of `deploy/server` do not run (`#!/bin/sh` with a
// carriage return stuck to it), neither on the machine nor inside the containers, which are Linux, and the
// migrations change their checksum (ADR 0061, "Changes from the review"). `.gitattributes` pins it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const git = (args, input) =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });

/** The files git tracks, and what it answers for each of them for an attribute. */
const tracked = git(["ls-files", "-z"]).split("\0").filter(Boolean);
function attribute(name) {
  // With `-z`, each answer is three fields: file, attribute and value.
  const fields = git(["check-attr", "-z", "--stdin", name], tracked.join("\0")).split("\0");
  const values = new Map();
  for (let i = 0; i + 2 < fields.length; i += 3) values.set(fields[i], fields[i + 2]);
  return values;
}

describe("the repository's line endings", () => {
  const eol = attribute("eol");
  const text = attribute("text");
  /** What has to run on Linux as is: the scripts and what builds the installation. */
  const scripts = tracked.filter((file) => file.startsWith("deploy/") || file.endsWith(".sh"));

  it("git checks out the deploy/ scripts with LF, whatever conversion the machine has", () => {
    assert.ok(scripts.includes("deploy/server/install.sh"));
    assert.ok(scripts.includes("deploy/server/backup.sh"));
    assert.ok(scripts.includes("deploy/server/restore.sh"));
    assert.deepEqual(
      scripts.filter((file) => eol.get(file) !== "lf"),
      [],
    );
  });

  it("and everything else: no file is left at the mercy of the machine's conversion", () => {
    // A file marked as binary (`-text`) is never converted. Any other carries LF.
    const exposed = tracked.filter((file) => text.get(file) !== "unset" && eol.get(file) !== "lf");
    assert.deepEqual(exposed, []);
  });

  it("no script of this copy carries a carriage return", () => {
    const shell = tracked.filter((file) => file.endsWith(".sh"));
    assert.ok(shell.length >= 3);
    assert.deepEqual(
      shell.filter((file) => readFileSync(join(ROOT, file)).includes("\r")),
      [],
    );
  });
});

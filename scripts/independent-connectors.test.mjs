// No connector depends on another connector (F1 criterion "Universal for real"; review of
// task 23, ADR 0095).
//
// Adding a connector changes no file outside its folder, except the lockfile, and removing one
// is deleting its folder (ADR 0081). Both stop holding if a connector uses code of
// another: the second has to open an `exports` to it (a file outside the first one's folder), and
// deleting the second leaves the first one unable to install. What two connectors share lives in a
// separate package that both declare (`packages/source-kit`).
//
// It is checked in two ways:
//   1. Reading each `package.json`: no connector declares an `@mixto/connector-*`. (That it does not
//      import it without declaring it is already looked at by rule 3 of `scripts/check-deps.mjs`.)
//   2. Doing it: on a copy of the repo, each connector's folder is deleted, one at a time, and
//      `pnpm install` has to pass with the rest.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const CONNECTOR_SCOPE = "@mixto/connector-";
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

/** The `packages/connector-*` folders that have a `package.json`, with what each declares. */
function connectorPackages(root) {
  const packages = join(root, "packages");
  return readdirSync(packages)
    .filter((name) => name.startsWith("connector-"))
    .filter((name) => existsSync(join(packages, name, "package.json")))
    .sort()
    .map((name) => ({
      dir: `packages/${name}`,
      pkg: JSON.parse(readFileSync(join(packages, name, "package.json"), "utf8")),
    }));
}

/** The connectors each connector declares as a dependency: `["folder -> package (field)"]`. */
function connectorDependencies(connectors) {
  const found = [];
  for (const { dir, pkg } of connectors) {
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        if (name.startsWith(CONNECTOR_SCOPE)) found.push(`${dir} -> ${name} (${field})`);
      }
    }
  }
  return found;
}

/** Runs a command in the copy. Returns `null` if it passed, or what it wrote on failing. */
function failureOf(cwd, command, args) {
  const env = { ...process.env };
  // pnpm resolves from where the command was typed (`INIT_CWD`): it has to be the copy.
  delete env.INIT_CWD;
  try {
    execFileSync(command, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return null;
  } catch (error) {
    return `${error.stdout ?? ""}\n${error.stderr ?? ""}`.trim() || String(error);
  }
}

/** The files git knows plus the new ones it does not ignore: the repo as it is on disk. */
function repoFiles(root) {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)));
}

test("the rule recognizes a connector that declares another, in any dependency field", () => {
  const connector = (id, fields = {}) => ({
    dir: `packages/connector-${id}`,
    pkg: { name: `${CONNECTOR_SCOPE}${id}`, ...fields },
  });
  assert.deepEqual(
    connectorDependencies([
      connector("one", { dependencies: { "@mixto/connectors": "workspace:*" } }),
      connector("two", { dependencies: { "@mixto/source-kit": "workspace:*" } }),
    ]),
    [],
  );
  assert.deepEqual(
    connectorDependencies([
      connector("one", { dependencies: { "@mixto/connector-two": "workspace:*" } }),
      connector("two", { devDependencies: { "@mixto/connector-one": "workspace:*" } }),
      connector("three", { peerDependencies: { "@mixto/connector-one": "*" } }),
      connector("four", { optionalDependencies: { "@mixto/connector-one": "*" } }),
    ]),
    [
      "packages/connector-one -> @mixto/connector-two (dependencies)",
      "packages/connector-two -> @mixto/connector-one (devDependencies)",
      "packages/connector-three -> @mixto/connector-one (peerDependencies)",
      "packages/connector-four -> @mixto/connector-one (optionalDependencies)",
    ],
  );
});

test("no connector of the repo declares another connector as a dependency", () => {
  const connectors = connectorPackages(REPO);
  assert.ok(connectors.length >= 2, "the repo's connectors were not found");
  assert.deepEqual(
    connectorDependencies(connectors),
    [],
    "a connector does not use another's code: what is shared goes in a separate package (packages/source-kit)",
  );
});

test("deleting any connector's folder lets the others install", {
  timeout: 600_000,
}, () => {
  const copy = mkdtempSync(join(tmpdir(), "mixto-independent-connectors-"));
  try {
    for (const file of repoFiles(REPO)) {
      mkdirSync(dirname(join(copy, file)), { recursive: true });
      cpSync(join(REPO, file), join(copy, file));
    }
    const lockfile = readFileSync(join(copy, "pnpm-lock.yaml"), "utf8");
    const connectors = connectorPackages(copy);
    assert.ok(connectors.length >= 2, "the copy's connectors were not found");
    // The copy installs whole, to begin with: if this fails, what follows says nothing.
    assert.equal(
      failureOf(copy, "pnpm", ["install", "--offline", "--frozen-lockfile", "--ignore-scripts"]),
      null,
      "the copy of the repo does not install as it is",
    );
    const aside = join(copy, ".removed-connector");
    const failures = [];
    for (const { dir } of connectors) {
      // Each connector is removed alone, from the same starting point: with its lockfile and all
      // the others in their place.
      renameSync(join(copy, dir), aside);
      // Resolving again asks for each package's version index, which a freshly
      // installed machine (CI, or a new computer) does not have stored: `--prefer-offline` uses the stored one and
      // only asks the network for what is missing.
      const failure = failureOf(copy, "pnpm", [
        "install",
        "--prefer-offline",
        "--no-frozen-lockfile",
        "--ignore-scripts",
      ]);
      if (failure !== null) failures.push(`without ${dir}, pnpm install fails:\n${failure}`);
      renameSync(aside, join(copy, dir));
      writeFileSync(join(copy, "pnpm-lock.yaml"), lockfile);
    }
    assert.deepEqual(failures, []);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

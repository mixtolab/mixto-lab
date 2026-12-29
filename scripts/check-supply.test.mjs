// Tests of the dependency supply chain check (line S4, ADR 0049), with no network and no node_modules.
// Each scenario passes the command made-up data on known vulnerabilities, licenses and exceptions.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkPinnedVersions,
  evaluateAdvisories,
  evaluateLicenses,
  isLicenseAllowed,
  isValidIsoDate,
  parseAuditOutput,
  parseLicensesOutput,
  validateExceptions,
} from "./check-supply.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT_PATH = fileURLToPath(new URL("./check-supply.mjs", import.meta.url));

/** Creates a minimal made-up monorepo on disk to try the whole command with no network. */
function makeTempRepo({
  rootDeps = { "lib-example": "1.2.3" },
  pkgDeps = { "@mixto/core": "workspace:*", "util-example": "2.0.0" },
  npmrc = "engine-strict=true\nsave-exact=true\n",
  packageManager = "pnpm@10.28.0",
  exceptions = { schemaVersion: 1, advisories: [], licenses: [] },
  workspaceYaml = 'packages:\n  - "packages/*"\n',
  rootExtra = {},
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "mixto-supply-test-"));
  mkdirSync(join(dir, "packages", "core"), { recursive: true });
  mkdirSync(join(dir, "packages", "demo"), { recursive: true });
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "pnpm-workspace.yaml"), workspaceYaml);
  writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\npackages: {}\n");
  if (npmrc !== null) writeFileSync(join(dir, ".npmrc"), npmrc);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify(
      { name: "demo-root", private: true, packageManager, devDependencies: rootDeps, ...rootExtra },
      null,
      2,
    ),
  );
  writeFileSync(
    join(dir, "packages", "core", "package.json"),
    JSON.stringify({ name: "@mixto/core", private: true, dependencies: {} }, null, 2),
  );
  writeFileSync(
    join(dir, "packages", "demo", "package.json"),
    JSON.stringify({ name: "@mixto/demo", private: true, dependencies: pkgDeps }, null, 2),
  );
  writeFileSync(
    join(dir, "scripts", "supply-exceptions.json"),
    JSON.stringify(exceptions, null, 2),
  );
  return dir;
}

function makeCleanAudit(advisories = {}) {
  return JSON.stringify({
    actions: [],
    advisories,
    muted: [],
    metadata: {
      vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 },
      dependencies: 10,
      devDependencies: 0,
      optionalDependencies: 0,
      totalDependencies: 10,
    },
  });
}

function makeCleanLicenses(extra = {}) {
  return JSON.stringify({
    MIT: [
      { name: "lib-example", versions: ["1.2.3"], license: "MIT" },
      { name: "util-example", versions: ["2.0.0"], license: "MIT" },
    ],
    ...extra,
  });
}

function runCli({ root, auditText, auditExitCode = 0, licensesText, today = "2026-11-19" }) {
  const auditFile = join(root, "audit-input.json");
  const licensesFile = join(root, "licenses-input.json");
  writeFileSync(auditFile, auditText, "utf8");
  writeFileSync(licensesFile, licensesText, "utf8");
  return spawnSync(
    process.execPath,
    [
      SCRIPT_PATH,
      "--root",
      root,
      "--audit-file",
      auditFile,
      "--audit-exit-code",
      String(auditExitCode),
      "--licenses-file",
      licensesFile,
      "--today",
      today,
    ],
    { encoding: "utf8" },
  );
}

describe("isValidIsoDate", () => {
  it("accepts real dates and rejects dates that do not exist or are malformed", () => {
    assert.equal(isValidIsoDate("2026-11-19"), true);
    assert.equal(isValidIsoDate("2024-02-29"), true);
    assert.equal(isValidIsoDate("2026-02-29"), false);
    assert.equal(isValidIsoDate("2026-02-30"), false);
    assert.equal(isValidIsoDate("2026-13-01"), false);
    assert.equal(isValidIsoDate("19-11-2026"), false);
    assert.equal(isValidIsoDate(""), false);
  });
});

describe("isLicenseAllowed (SPDX expressions)", () => {
  it("allows simple permissive licenses and valid compound expressions", () => {
    assert.equal(isLicenseAllowed("MIT"), true);
    assert.equal(isLicenseAllowed("Apache-2.0"), true);
    assert.equal(isLicenseAllowed("BSD-3-Clause"), true);
    assert.equal(isLicenseAllowed("ISC"), true);
    assert.equal(isLicenseAllowed("0BSD"), true);
    assert.equal(isLicenseAllowed("MIT-0"), true);
    assert.equal(isLicenseAllowed("BlueOak-1.0.0"), true);
    assert.equal(isLicenseAllowed("MIT OR Apache-2.0"), true);
    assert.equal(isLicenseAllowed("Apache-2.0 AND MIT"), true);
    assert.equal(isLicenseAllowed("(MIT OR GPL-3.0-only)"), true);
    assert.equal(isLicenseAllowed("(MIT OR Apache-2.0) AND ISC"), true);
    // SPDX precedence: AND binds tighter than OR -> MIT OR (Apache-2.0 AND GPL-3.0-only) = true
    assert.equal(isLicenseAllowed("MIT OR Apache-2.0 AND GPL-3.0-only"), true);
  });

  it("rejects copyleft, unknown, empty and broken or ambiguous expressions", () => {
    assert.equal(isLicenseAllowed("GPL-3.0-only"), false);
    assert.equal(isLicenseAllowed("AGPL-3.0-or-later"), false);
    assert.equal(isLicenseAllowed("LGPL-3.0-or-later"), false);
    assert.equal(isLicenseAllowed("MPL-2.0"), false);
    assert.equal(isLicenseAllowed("CC-BY-4.0"), false);
    assert.equal(isLicenseAllowed("MIT AND GPL-3.0-only"), false);
    // SPDX precedence: GPL-3.0-only OR (MIT AND GPL-2.0-only) = false
    assert.equal(isLicenseAllowed("GPL-3.0-only OR MIT AND GPL-2.0-only"), false);
    assert.equal(isLicenseAllowed("Apache-2.0 WITH LLVM-exception"), false);
    assert.equal(isLicenseAllowed("Unknown"), false);
    assert.equal(isLicenseAllowed("UNLICENSED"), false);
    assert.equal(isLicenseAllowed("SEE LICENSE IN LICENSE.md"), false);
    assert.equal(isLicenseAllowed(""), false);
    assert.equal(isLicenseAllowed("(MIT"), false);
    assert.equal(isLicenseAllowed("MIT Apache-2.0"), false);
    assert.equal(isLicenseAllowed("MIT or Apache-2.0"), false);
  });
});

describe("validateExceptions", () => {
  it("rejects exceptions with no reason, with an invalid date or a wildcard that is too broad", () => {
    const res = validateExceptions({
      schemaVersion: 1,
      advisories: [
        { id: "GHSA-1111-2222-3333", package: "demo", reason: "", expires: "2026-02-30" },
      ],
      licenses: [
        { package: "*", license: "GPL-3.0-only", reason: "too broad" },
        { package: "@scope/*", license: "GPL-3.0-only", reason: "too broad" },
      ],
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("reason")));
    assert.ok(res.errors.some((e) => e.includes("expires")));
    assert.ok(res.errors.some((e) => e.includes("licenses[0]")));
    assert.ok(res.errors.some((e) => e.includes("licenses[1]")));
  });

  it("validates the repository's real file scripts/supply-exceptions.json", () => {
    const raw = JSON.parse(
      readFileSync(join(REPO_ROOT, "scripts", "supply-exceptions.json"), "utf8"),
    );
    const res = validateExceptions(raw);
    assert.equal(res.ok, true, `Invalid exceptions:\n${res.errors.join("\n")}`);
  });
});

describe("checkPinnedVersions", () => {
  it("passes on the real repository (all the external dependencies are pinned)", () => {
    const res = checkPinnedVersions(REPO_ROOT);
    assert.deepEqual(res.errors, []);
    assert.ok(
      res.checkedDeps >= 45,
      `at least 45 pinned dependencies were expected, there were ${res.checkedDeps}`,
    );
  });

  it("fails when a package.json uses ^, ~, * or latest, or save-exact=true is missing", () => {
    const dir = makeTempRepo({
      rootDeps: { "lib-rango": "^1.2.3", "lib-virgulilla": "~2.0.0", "lib-libre": "latest" },
      npmrc: "engine-strict=true\n",
      packageManager: "pnpm@^10.0.0",
    });
    try {
      const res = checkPinnedVersions(dir);
      assert.ok(res.errors.some((e) => e.includes("save-exact=true")));
      assert.ok(res.errors.some((e) => e.includes("packageManager")));
      assert.ok(res.errors.some((e) => e.includes("lib-rango")));
      assert.ok(res.errors.some((e) => e.includes("lib-virgulilla")));
      assert.ok(res.errors.some((e) => e.includes("lib-libre")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  describe("override and fields of pnpm-workspace.yaml", () => {
    const withYaml = (extra) => `packages:\n  - "packages/*"\n\n${extra}`;
    function errors(opts) {
      const dir = makeTempRepo(opts);
      try {
        return checkPinnedVersions(dir).errors;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it("an override with a range in pnpm-workspace.yaml fails, with file, package and version", () => {
      const e = errors({
        workspaceYaml: withYaml('overrides:\n  "dep-example>sub-example": ^1.2.0\n'),
      });
      assert.ok(
        e.some(
          (m) =>
            m.includes("pnpm-workspace.yaml") &&
            m.includes("dep-example>sub-example") &&
            m.includes("^1.2.0"),
        ),
        e.join("\n"),
      );
    });

    it("an exact override in pnpm-workspace.yaml passes, with quotes and comments", () => {
      const e = errors({
        workspaceYaml: withYaml(
          "# version pinned because of a known vulnerability\noverrides:\n  'dep-example>sub-example': \"1.2.3\" # exact\n  other-example: 4.5.6\n",
        ),
      });
      assert.deepEqual(e, []);
    });

    it("an override with a range in package.json fails, in pnpm.overrides and in overrides", () => {
      const e = errors({
        rootExtra: {
          pnpm: { overrides: { "dep-one": "~2.0.0" } },
          overrides: { "dep-two": ">=3.0.0" },
        },
      });
      assert.ok(
        e.some((m) => m.includes("package.json") && m.includes("dep-one") && m.includes("~2.0.0")),
      );
      assert.ok(
        e.some((m) => m.includes("package.json") && m.includes("dep-two") && m.includes(">=3.0.0")),
      );
    });

    it("a patch of an exact version in patches/ passes; with a range or outside patches/ it fails", () => {
      const dir = makeTempRepo({
        workspaceYaml: withYaml(
          'patchedDependencies:\n  lib-example@1.2.3: patches/lib-example@1.2.3.patch\n  "@org/other@2.0.0": patches/other.patch\n',
        ),
      });
      try {
        mkdirSync(join(dir, "patches"));
        writeFileSync(join(dir, "patches", "lib-example@1.2.3.patch"), "");
        writeFileSync(join(dir, "patches", "other.patch"), "");
        assert.deepEqual(checkPinnedVersions(dir).errors, []);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      const wrong = errors({
        workspaceYaml: withYaml(
          "patchedDependencies:\n  lib-example@^1.2.0: patches/missing.patch\n  no-version: ../outside.patch\n",
        ),
      });
      assert.ok(wrong.some((m) => m.includes("lib-example@^1.2.0") && m.includes("exact version")));
      assert.ok(wrong.some((m) => m.includes("no-version") && m.includes("exact version")));
      assert.ok(wrong.some((m) => m.includes("patches/missing.patch") && m.includes("patches/")));
      assert.ok(wrong.some((m) => m.includes("../outside.patch")));
    });

    it("in the pnpm field of the root package.json the patches have the same rules", () => {
      // pnpm 10 reads `patchedDependencies` and the settings that let a patch drop from there: measured in
      // the review, with them the installation ends with 0 and the library without the patch.
      const dir = makeTempRepo({
        rootExtra: {
          pnpm: { patchedDependencies: { "lib-example@1.2.3": "patches/lib-example@1.2.3.patch" } },
        },
      });
      try {
        mkdirSync(join(dir, "patches"));
        writeFileSync(join(dir, "patches", "lib-example@1.2.3.patch"), "");
        assert.deepEqual(checkPinnedVersions(dir).errors, []);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      const withoutVersion = errors({
        rootExtra: { pnpm: { patchedDependencies: { "lib-example": "patches/lib.patch" } } },
      });
      assert.ok(
        withoutVersion.some(
          (m) =>
            m.startsWith("package.json (pnpm)") &&
            m.includes('"lib-example" does not say an exact version'),
        ),
        withoutVersion.join("\n"),
      );
      for (const setting of [
        "allowUnusedPatches",
        "ignorePatchFailures",
        "allowNonAppliedPatches",
      ]) {
        const e = errors({ rootExtra: { pnpm: { [setting]: true } } });
        assert.ok(
          e.some(
            (m) =>
              m.startsWith("package.json (pnpm)") &&
              m.includes(setting) &&
              m.includes("without the patch"),
          ),
          `${setting}: ${e.join("\n")}`,
        );
        // And in pnpm-workspace.yaml, where pnpm reads it too.
        const y = errors({ workspaceYaml: withYaml(`${setting}: true\n`) });
        assert.ok(
          y.some((m) => m.startsWith("pnpm-workspace.yaml") && m.includes(setting)),
          `${setting}: ${y.join("\n")}`,
        );
      }
      const other = errors({ rootExtra: { pnpm: { somethingNew: true } } });
      assert.ok(
        other.some((m) => m.includes('"somethingNew" is not reviewed')),
        other.join("\n"),
      );
      const notAMap = errors({ rootExtra: { pnpm: ["x"] } });
      assert.ok(notAMap.some((m) => m.includes("package.json (pnpm): expected a map")));
    });

    it("a catalog with a range fails and an exact one passes", () => {
      const wrong = errors({
        workspaceYaml: withYaml(
          "catalog:\n  dep-example: ^1.0.0\ncatalogs:\n  old:\n    other: latest\n",
        ),
      });
      assert.ok(wrong.some((m) => m.includes("dep-example") && m.includes("^1.0.0")));
      assert.ok(wrong.some((m) => m.includes("other") && m.includes("latest")));
      assert.deepEqual(errors({ workspaceYaml: withYaml("catalog:\n  dep-example: 1.0.0\n") }), []);
    });

    it("an unknown field or a form that is not understood fails instead of passing", () => {
      const field = errors({
        workspaceYaml: withYaml("patchedDependencies:\n  dep: parches/dep.patch\n"),
      });
      assert.ok(field.some((m) => m.includes("patchedDependencies")));
      const inline = errors({ workspaceYaml: withYaml("overrides: { dep-example: ^1.0.0 }\n") });
      assert.ok(
        inline.some((m) => m.includes("pnpm-workspace.yaml") && m.includes("could not be read")),
      );
      const anchor = errors({ workspaceYaml: withYaml("overrides:\n  dep: &v 1.0.0\n") });
      assert.ok(anchor.some((m) => m.includes("could not be read")));
    });
  });
});

describe("parseAuditOutput and failing closed with no network", () => {
  it("tells apart lack of network or a registry error and never treats it as no vulnerabilities", () => {
    const connRefused = parseAuditOutput({
      stdout: JSON.stringify({
        error: { code: "ECONNREFUSED", message: "connect ECONNREFUSED 127.0.0.1:1" },
      }),
      exitCode: 1,
    });
    assert.equal(connRefused.ok, false);
    assert.equal(connRefused.unavailable, true);
    assert.match(connRefused.message, /does NOT mean there are no vulnerabilities/);

    const nonJson = parseAuditOutput({
      stdout: "[ERROR] GET https://registry.example/audit: fetch failed",
      exitCode: 1,
    });
    assert.equal(nonJson.ok, false);
    assert.equal(nonJson.unavailable, true);

    const missingBlock = parseAuditOutput({ stdout: "{}", exitCode: 0 });
    assert.equal(missingBlock.ok, false);

    const nonZeroEmpty = parseAuditOutput({ stdout: makeCleanAudit({}), exitCode: 1 });
    assert.equal(nonZeroEmpty.ok, false);
  });
});

describe("parseLicensesOutput", () => {
  it("fails closed if there are no installed packages", () => {
    const empty = parseLicensesOutput({ stdout: "{}", exitCode: 0 });
    assert.equal(empty.ok, false);
    assert.match(empty.message, /pnpm install --frozen-lockfile/);
  });
});

describe("command check-supply.mjs end to end with no network", () => {
  it("passes with pinned dependencies, no vulnerabilities over the threshold and allowed licenses", () => {
    const dir = makeTempRepo();
    try {
      const res = runCli({
        root: dir,
        auditText: makeCleanAudit({
          1001: {
            id: 1001,
            github_advisory_id: "GHSA-aaaa-bbbb-cccc",
            module_name: "herramienta-dev",
            severity: "moderate",
            title: "Made-up moderate advisory under the threshold",
            findings: [{ version: "0.1.0", paths: ["herramienta-dev"] }],
          },
        }),
        auditExitCode: 1,
        licensesText: makeCleanLicenses(),
      });
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, /Advisory \(moderate, time limit 30 days\)/);
      assert.match(res.stdout, /Dependency supply chain green/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails with a known vulnerability over the threshold (high or critical), even a transitive one", () => {
    const dir = makeTempRepo();
    try {
      const res = runCli({
        root: dir,
        auditText: makeCleanAudit({
          2001: {
            id: 2001,
            github_advisory_id: "GHSA-high-0001-test",
            module_name: "made-up-subdep",
            severity: "high",
            title: "Made-up high transitive vulnerability",
            findings: [{ version: "1.0.0", paths: ["lib-example>made-up-subdep"] }],
          },
        }),
        auditExitCode: 1,
        licensesText: makeCleanLicenses(),
      });
      assert.equal(res.status, 1);
      assert.match(res.stderr, /Vulnerability high over the threshold/);
      assert.match(res.stderr, /GHSA-high-0001-test/);
      assert.match(res.stderr, /made-up-subdep@1\.0\.0/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes with an exception in force up to its exact date and fails the next day (expired)", () => {
    const dir = makeTempRepo({
      exceptions: {
        schemaVersion: 1,
        advisories: [
          {
            id: "GHSA-crit-9999-test",
            package: "paquete-critico",
            reason: "Patch pending from the maintainer; the affected function is not called.",
            expires: "2026-11-25",
          },
        ],
        licenses: [],
      },
    });
    try {
      const auditText = makeCleanAudit({
        3001: {
          id: 3001,
          github_advisory_id: "GHSA-crit-9999-test",
          module_name: "paquete-critico",
          severity: "critical",
          title: "Made-up critical vulnerability",
          findings: [{ version: "3.1.4", paths: ["paquete-critico"] }],
        },
      });
      const licensesText = makeCleanLicenses();

      // On the very day of expiry it is still in force
      const onBoundary = runCli({
        root: dir,
        auditText,
        auditExitCode: 1,
        licensesText,
        today: "2026-11-25",
      });
      assert.equal(onBoundary.status, 0, onBoundary.stderr);
      assert.match(onBoundary.stdout, /Exception in force until 2026-11-25/);

      // The next day it has expired and it fails again
      const expired = runCli({
        root: dir,
        auditText,
        auditExitCode: 1,
        licensesText,
        today: "2026-11-26",
      });
      assert.equal(expired.status, 1);
      assert.match(expired.stderr, /Expired vulnerability exception/);
      assert.match(expired.stderr, /with an expired exception \(2026-11-25\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails when a license is outside the list or unknown", () => {
    const dir = makeTempRepo();
    try {
      const res = runCli({
        root: dir,
        auditText: makeCleanAudit({}),
        licensesText: makeCleanLicenses({
          "GPL-3.0-only": [{ name: "gpl-package", versions: ["1.0.0"], license: "GPL-3.0-only" }],
          Unknown: [{ name: "package-without-license", versions: ["0.5.0"], license: "Unknown" }],
        }),
      });
      assert.equal(res.status, 1);
      assert.match(res.stderr, /gpl-package@1\.0\.0.*GPL-3\.0-only/);
      assert.match(res.stderr, /package-without-license@0\.5\.0.*Unknown/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts a license in exceptions with a reason and fails again if the license changes or it expires", () => {
    const dir = makeTempRepo({
      exceptions: {
        schemaVersion: 1,
        advisories: [],
        licenses: [
          {
            package: "@ejemplo/nativo-*",
            license: "LGPL-3.0-or-later",
            reason: "Example dynamic library, reviewed.",
            expires: "2026-12-01",
          },
        ],
      },
    });
    try {
      // In force and with the license declared in the exception
      const ok = runCli({
        root: dir,
        auditText: makeCleanAudit({}),
        licensesText: makeCleanLicenses({
          "LGPL-3.0-or-later": [
            {
              name: "@ejemplo/nativo-linux-x64",
              versions: ["1.0.0"],
              license: "LGPL-3.0-or-later",
            },
          ],
        }),
        today: "2026-11-19",
      });
      assert.equal(ok.status, 0, ok.stderr);
      assert.match(ok.stdout, /License exception/);

      // If the package changes to GPL-3.0-only, the exception no longer covers it
      const changed = runCli({
        root: dir,
        auditText: makeCleanAudit({}),
        licensesText: makeCleanLicenses({
          "GPL-3.0-only": [
            { name: "@ejemplo/nativo-linux-x64", versions: ["2.0.0"], license: "GPL-3.0-only" },
          ],
        }),
        today: "2026-11-19",
      });
      assert.equal(changed.status, 1);
      assert.match(changed.stderr, /License not allowed/);

      // If the license exception expires, it fails again
      const expired = runCli({
        root: dir,
        auditText: makeCleanAudit({}),
        licensesText: makeCleanLicenses({
          "LGPL-3.0-or-later": [
            {
              name: "@ejemplo/nativo-linux-x64",
              versions: ["1.0.0"],
              license: "LGPL-3.0-or-later",
            },
          ],
        }),
        today: "2026-12-02",
      });
      assert.equal(expired.status, 1);
      assert.match(expired.stderr, /Expired license exception/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails clearly when the vulnerability registry does not answer (no network)", () => {
    const dir = makeTempRepo();
    try {
      const res = runCli({
        root: dir,
        auditText: JSON.stringify({
          error: { code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND registry.npmjs.org" },
        }),
        auditExitCode: 1,
        licensesText: makeCleanLicenses(),
      });
      assert.equal(res.status, 1);
      assert.match(res.stderr, /lack of network or a registry failure/);
      assert.match(res.stderr, /does NOT mean there are no vulnerabilities/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks that .github/workflows/ci.yml runs pnpm check:supply in a step of its own", () => {
    const ci = readFileSync(join(REPO_ROOT, ".github", "workflows", "ci.yml"), "utf8");
    assert.match(ci, /^\s*-\s*run:\s*pnpm check:supply\b/m);
  });
});

describe("evaluateAdvisories and evaluateLicenses (edge cases)", () => {
  it("an exception lasts no longer than its severity allows", () => {
    const advisory = (severity) => ({
      id: 7,
      github_advisory_id: "GHSA-1111-2222-3333",
      module_name: "demo",
      severity,
      title: "Falla",
      findings: [],
    });
    const run = (severity, expires) =>
      evaluateAdvisories(
        [advisory(severity)],
        {
          schemaVersion: 1,
          advisories: [{ id: "GHSA-1111-2222-3333", package: "demo", reason: "No patch", expires }],
          licenses: [],
        },
        "2026-12-29",
      );
    assert.equal(run("critical", "2027-01-05").failures.length, 0);
    assert.equal(run("critical", "2027-01-06").failures.length, 1);
    assert.equal(run("high", "2027-01-12").failures.length, 0);
    assert.equal(run("high", "2027-01-13").failures.length, 1);
    assert.equal(run("critical", "2099-12-31").failures.length, 1);
  });

  it("fails closed on an unknown severity and on expired exceptions with no active advisory", () => {
    const res = evaluateAdvisories(
      [
        {
          id: 9,
          module_name: "demo",
          severity: "emergency",
          title: "New severity",
          findings: [],
        },
      ],
      {
        schemaVersion: 1,
        advisories: [
          {
            id: "GHSA-old-0000-0000",
            package: "otra",
            reason: "Already solved",
            expires: "2026-10-01",
          },
        ],
        licenses: [],
      },
      "2026-11-19",
    );
    assert.equal(res.failures.length, 2);
    assert.ok(res.failures.some((f) => f.includes("Expired vulnerability exception")));
    assert.ok(res.failures.some((f) => f.includes("Vulnerability emergency over the threshold")));
  });

  it("fails if the license group does not match the package's license", () => {
    const res = evaluateLicenses(
      [{ name: "demo", versions: ["1.0.0"], license: "GPL-3.0-only", groupLicense: "MIT" }],
      { schemaVersion: 1, advisories: [], licenses: [] },
      "2026-11-19",
    );
    assert.equal(res.failures.length, 1);
    assert.match(res.failures[0], /Inconsistent license/);
  });
});

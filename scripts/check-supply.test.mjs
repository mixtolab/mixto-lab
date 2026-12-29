// Pruebas del control de cadena de dependencias (línea S4, ADR 0049), sin red y sin node_modules.
// Cada escenario le pasa al comando datos inventados de fallas conocidas, licencias y excepciones.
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

/** Crea un monorepo mínimo inventado en disco para probar el comando completo sin red. */
function makeTempRepo({
  rootDeps = { "lib-ejemplo": "1.2.3" },
  pkgDeps = { "@mixto/core": "workspace:*", "util-ejemplo": "2.0.0" },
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
      { name: "lib-ejemplo", versions: ["1.2.3"], license: "MIT" },
      { name: "util-ejemplo", versions: ["2.0.0"], license: "MIT" },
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
  it("acepta fechas reales y rechaza fechas inexistentes o mal formadas", () => {
    assert.equal(isValidIsoDate("2026-11-19"), true);
    assert.equal(isValidIsoDate("2024-02-29"), true);
    assert.equal(isValidIsoDate("2026-02-29"), false);
    assert.equal(isValidIsoDate("2026-02-30"), false);
    assert.equal(isValidIsoDate("2026-13-01"), false);
    assert.equal(isValidIsoDate("19-11-2026"), false);
    assert.equal(isValidIsoDate(""), false);
  });
});

describe("isLicenseAllowed (expresiones SPDX)", () => {
  it("permite licencias permisivas simples y expresiones compuestas válidas", () => {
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
    // Precedencia SPDX: AND ata más fuerte que OR -> MIT OR (Apache-2.0 AND GPL-3.0-only) = true
    assert.equal(isLicenseAllowed("MIT OR Apache-2.0 AND GPL-3.0-only"), true);
  });

  it("rechaza copyleft, desconocidas, vacías y expresiones rotas o ambiguas", () => {
    assert.equal(isLicenseAllowed("GPL-3.0-only"), false);
    assert.equal(isLicenseAllowed("AGPL-3.0-or-later"), false);
    assert.equal(isLicenseAllowed("LGPL-3.0-or-later"), false);
    assert.equal(isLicenseAllowed("MPL-2.0"), false);
    assert.equal(isLicenseAllowed("CC-BY-4.0"), false);
    assert.equal(isLicenseAllowed("MIT AND GPL-3.0-only"), false);
    // Precedencia SPDX: GPL-3.0-only OR (MIT AND GPL-2.0-only) = false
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
  it("rechaza excepciones sin razón, con fecha inválida o comodín demasiado amplio", () => {
    const res = validateExceptions({
      schemaVersion: 1,
      advisories: [
        { id: "GHSA-1111-2222-3333", package: "demo", reason: "", expires: "2026-02-30" },
      ],
      licenses: [
        { package: "*", license: "GPL-3.0-only", reason: "demasiado amplio" },
        { package: "@scope/*", license: "GPL-3.0-only", reason: "demasiado amplio" },
      ],
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("reason")));
    assert.ok(res.errors.some((e) => e.includes("expires")));
    assert.ok(res.errors.some((e) => e.includes("licenses[0]")));
    assert.ok(res.errors.some((e) => e.includes("licenses[1]")));
  });

  it("valida el archivo real scripts/supply-exceptions.json del repositorio", () => {
    const raw = JSON.parse(
      readFileSync(join(REPO_ROOT, "scripts", "supply-exceptions.json"), "utf8"),
    );
    const res = validateExceptions(raw);
    assert.equal(res.ok, true, `Excepciones inválidas:\n${res.errors.join("\n")}`);
  });
});

describe("checkPinnedVersions", () => {
  it("pasa sobre el repositorio real (todas las dependencias externas están fijadas)", () => {
    const res = checkPinnedVersions(REPO_ROOT);
    assert.deepEqual(res.errors, []);
    assert.ok(
      res.checkedDeps >= 45,
      `se esperaban al menos 45 dependencias fijadas, hubo ${res.checkedDeps}`,
    );
  });

  it("falla cuando un package.json usa ^, ~, * o latest, o falta save-exact=true", () => {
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
  describe("override y campos de pnpm-workspace.yaml", () => {
    const conYaml = (extra) => `packages:\n  - "packages/*"\n\n${extra}`;
    function errores(opts) {
      const dir = makeTempRepo(opts);
      try {
        return checkPinnedVersions(dir).errors;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it("un override con rango en pnpm-workspace.yaml falla, con archivo, paquete y versión", () => {
      const e = errores({
        workspaceYaml: conYaml('overrides:\n  "dep-ejemplo>sub-ejemplo": ^1.2.0\n'),
      });
      assert.ok(
        e.some(
          (m) =>
            m.includes("pnpm-workspace.yaml") &&
            m.includes("dep-ejemplo>sub-ejemplo") &&
            m.includes("^1.2.0"),
        ),
        e.join("\n"),
      );
    });

    it("un override exacto en pnpm-workspace.yaml pasa, con comillas y comentarios", () => {
      const e = errores({
        workspaceYaml: conYaml(
          "# versión fijada por una falla conocida\noverrides:\n  'dep-ejemplo>sub-ejemplo': \"1.2.3\" # exacta\n  otro-ejemplo: 4.5.6\n",
        ),
      });
      assert.deepEqual(e, []);
    });

    it("un override con rango en package.json falla, en pnpm.overrides y en overrides", () => {
      const e = errores({
        rootExtra: {
          pnpm: { overrides: { "dep-uno": "~2.0.0" } },
          overrides: { "dep-dos": ">=3.0.0" },
        },
      });
      assert.ok(
        e.some((m) => m.includes("package.json") && m.includes("dep-uno") && m.includes("~2.0.0")),
      );
      assert.ok(
        e.some((m) => m.includes("package.json") && m.includes("dep-dos") && m.includes(">=3.0.0")),
      );
    });

    it("un parche de una versión exacta en patches/ pasa; con rango o fuera de patches/ falla", () => {
      const dir = makeTempRepo({
        workspaceYaml: conYaml(
          'patchedDependencies:\n  lib-ejemplo@1.2.3: patches/lib-ejemplo@1.2.3.patch\n  "@org/otra@2.0.0": patches/otra.patch\n',
        ),
      });
      try {
        mkdirSync(join(dir, "patches"));
        writeFileSync(join(dir, "patches", "lib-ejemplo@1.2.3.patch"), "");
        writeFileSync(join(dir, "patches", "otra.patch"), "");
        assert.deepEqual(checkPinnedVersions(dir).errors, []);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      const mal = errores({
        workspaceYaml: conYaml(
          "patchedDependencies:\n  lib-ejemplo@^1.2.0: patches/falta.patch\n  sin-version: ../afuera.patch\n",
        ),
      });
      assert.ok(mal.some((m) => m.includes("lib-ejemplo@^1.2.0") && m.includes("versión exacta")));
      assert.ok(mal.some((m) => m.includes("sin-version") && m.includes("versión exacta")));
      assert.ok(mal.some((m) => m.includes("patches/falta.patch") && m.includes("patches/")));
      assert.ok(mal.some((m) => m.includes("../afuera.patch")));
    });

    it("en el campo pnpm del package.json raíz los parches tienen las mismas reglas", () => {
      // pnpm 10 lee de ahí `patchedDependencies` y los ajustes que dejan caer un parche: medido en
      // la revisión, con ellos la instalación termina con 0 y la librería sin parche.
      const dir = makeTempRepo({
        rootExtra: {
          pnpm: { patchedDependencies: { "lib-ejemplo@1.2.3": "patches/lib-ejemplo@1.2.3.patch" } },
        },
      });
      try {
        mkdirSync(join(dir, "patches"));
        writeFileSync(join(dir, "patches", "lib-ejemplo@1.2.3.patch"), "");
        assert.deepEqual(checkPinnedVersions(dir).errors, []);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      const sinVersion = errores({
        rootExtra: { pnpm: { patchedDependencies: { "lib-ejemplo": "patches/lib.patch" } } },
      });
      assert.ok(
        sinVersion.some(
          (m) =>
            m.startsWith("package.json (pnpm)") &&
            m.includes('"lib-ejemplo" no dice una versión exacta'),
        ),
        sinVersion.join("\n"),
      );
      for (const ajuste of [
        "allowUnusedPatches",
        "ignorePatchFailures",
        "allowNonAppliedPatches",
      ]) {
        const e = errores({ rootExtra: { pnpm: { [ajuste]: true } } });
        assert.ok(
          e.some(
            (m) =>
              m.startsWith("package.json (pnpm)") && m.includes(ajuste) && m.includes("sin parche"),
          ),
          `${ajuste}: ${e.join("\n")}`,
        );
        // Y en pnpm-workspace.yaml, donde pnpm también lo lee.
        const y = errores({ workspaceYaml: conYaml(`${ajuste}: true\n`) });
        assert.ok(
          y.some((m) => m.startsWith("pnpm-workspace.yaml") && m.includes(ajuste)),
          `${ajuste}: ${y.join("\n")}`,
        );
      }
      const otro = errores({ rootExtra: { pnpm: { algoNuevo: true } } });
      assert.ok(
        otro.some((m) => m.includes('"algoNuevo" no está revisado')),
        otro.join("\n"),
      );
      const noMapa = errores({ rootExtra: { pnpm: ["x"] } });
      assert.ok(noMapa.some((m) => m.includes("package.json (pnpm): se esperaba un mapa")));
    });

    it("un catalog con rango falla y uno exacto pasa", () => {
      const mal = errores({
        workspaceYaml: conYaml(
          "catalog:\n  dep-ejemplo: ^1.0.0\ncatalogs:\n  viejo:\n    otro: latest\n",
        ),
      });
      assert.ok(mal.some((m) => m.includes("dep-ejemplo") && m.includes("^1.0.0")));
      assert.ok(mal.some((m) => m.includes("otro") && m.includes("latest")));
      assert.deepEqual(errores({ workspaceYaml: conYaml("catalog:\n  dep-ejemplo: 1.0.0\n") }), []);
    });

    it("un campo desconocido o una forma que no se entiende falla en vez de pasar", () => {
      const campo = errores({
        workspaceYaml: conYaml("patchedDependencies:\n  dep: parches/dep.patch\n"),
      });
      assert.ok(campo.some((m) => m.includes("patchedDependencies")));
      const enLinea = errores({ workspaceYaml: conYaml("overrides: { dep-ejemplo: ^1.0.0 }\n") });
      assert.ok(
        enLinea.some((m) => m.includes("pnpm-workspace.yaml") && m.includes("no se pudo leer")),
      );
      const ancla = errores({ workspaceYaml: conYaml("overrides:\n  dep: &v 1.0.0\n") });
      assert.ok(ancla.some((m) => m.includes("no se pudo leer")));
    });
  });
});

describe("parseAuditOutput y fallo cerrado sin red", () => {
  it("distingue falta de red o error del registro y nunca lo trata como sin fallas", () => {
    const connRefused = parseAuditOutput({
      stdout: JSON.stringify({
        error: { code: "ECONNREFUSED", message: "connect ECONNREFUSED 127.0.0.1:1" },
      }),
      exitCode: 1,
    });
    assert.equal(connRefused.ok, false);
    assert.equal(connRefused.unavailable, true);
    assert.match(connRefused.message, /NO significa que no haya fallas/);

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
  it("falla cerrado si no hay paquetes instalados", () => {
    const empty = parseLicensesOutput({ stdout: "{}", exitCode: 0 });
    assert.equal(empty.ok, false);
    assert.match(empty.message, /pnpm install --frozen-lockfile/);
  });
});

describe("comando check-supply.mjs de punta a punta sin red", () => {
  it("pasa con dependencias fijadas, sin fallas sobre umbral y licencias permitidas", () => {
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
            title: "Aviso moderado inventado bajo el umbral",
            findings: [{ version: "0.1.0", paths: ["herramienta-dev"] }],
          },
        }),
        auditExitCode: 1,
        licensesText: makeCleanLicenses(),
      });
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, /Aviso \(moderate, plazo 30 días\)/);
      assert.match(res.stdout, /Cadena de dependencias en verde/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falla con una falla conocida sobre el umbral (high o critical), incluso transitiva", () => {
    const dir = makeTempRepo();
    try {
      const res = runCli({
        root: dir,
        auditText: makeCleanAudit({
          2001: {
            id: 2001,
            github_advisory_id: "GHSA-high-0001-test",
            module_name: "subdep-inventada",
            severity: "high",
            title: "Falla alta transitiva inventada",
            findings: [{ version: "1.0.0", paths: ["lib-ejemplo>subdep-inventada"] }],
          },
        }),
        auditExitCode: 1,
        licensesText: makeCleanLicenses(),
      });
      assert.equal(res.status, 1);
      assert.match(res.stderr, /Falla high sobre el umbral/);
      assert.match(res.stderr, /GHSA-high-0001-test/);
      assert.match(res.stderr, /subdep-inventada@1\.0\.0/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pasa con una excepción vigente hasta su fecha exacta y falla al día siguiente (vencida)", () => {
    const dir = makeTempRepo({
      exceptions: {
        schemaVersion: 1,
        advisories: [
          {
            id: "GHSA-crit-9999-test",
            package: "paquete-critico",
            reason: "Parche pendiente del mantenedor; la función afectada no se invoca.",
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
          title: "Falla crítica inventada",
          findings: [{ version: "3.1.4", paths: ["paquete-critico"] }],
        },
      });
      const licensesText = makeCleanLicenses();

      // El mismo día del vencimiento todavía está vigente
      const onBoundary = runCli({
        root: dir,
        auditText,
        auditExitCode: 1,
        licensesText,
        today: "2026-11-25",
      });
      assert.equal(onBoundary.status, 0, onBoundary.stderr);
      assert.match(onBoundary.stdout, /Excepción vigente hasta 2026-11-25/);

      // Al día siguiente ya está vencida y vuelve a fallar
      const expired = runCli({
        root: dir,
        auditText,
        auditExitCode: 1,
        licensesText,
        today: "2026-11-26",
      });
      assert.equal(expired.status, 1);
      assert.match(expired.stderr, /Excepción de falla vencida/);
      assert.match(expired.stderr, /con excepción vencida \(2026-11-25\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falla cuando una licencia está fuera de la lista o es desconocida", () => {
    const dir = makeTempRepo();
    try {
      const res = runCli({
        root: dir,
        auditText: makeCleanAudit({}),
        licensesText: makeCleanLicenses({
          "GPL-3.0-only": [{ name: "paquete-gpl", versions: ["1.0.0"], license: "GPL-3.0-only" }],
          Unknown: [{ name: "paquete-sin-licencia", versions: ["0.5.0"], license: "Unknown" }],
        }),
      });
      assert.equal(res.status, 1);
      assert.match(res.stderr, /paquete-gpl@1\.0\.0.*GPL-3\.0-only/);
      assert.match(res.stderr, /paquete-sin-licencia@0\.5\.0.*Unknown/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("acepta una licencia en excepciones con razón y vuelve a fallar si cambia de licencia o vence", () => {
    const dir = makeTempRepo({
      exceptions: {
        schemaVersion: 1,
        advisories: [],
        licenses: [
          {
            package: "@ejemplo/nativo-*",
            license: "LGPL-3.0-or-later",
            reason: "Biblioteca dinámica de ejemplo revisada.",
            expires: "2026-12-01",
          },
        ],
      },
    });
    try {
      // Vigente y con la licencia declarada en la excepción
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
      assert.match(ok.stdout, /Excepción de licencia/);

      // Si el paquete cambia a GPL-3.0-only, la excepción ya no lo cubre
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
      assert.match(changed.stderr, /Licencia no permitida/);

      // Si la excepción de licencia vence, vuelve a fallar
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
      assert.match(expired.stderr, /Excepción de licencia vencida/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falla claramente cuando el registro de fallas no responde (sin red)", () => {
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
      assert.match(res.stderr, /falta de red o falla del registro/);
      assert.match(res.stderr, /NO significa que no haya fallas/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("verifica que .github/workflows/ci.yml corre pnpm check:supply en su propio paso", () => {
    const ci = readFileSync(join(REPO_ROOT, ".github", "workflows", "ci.yml"), "utf8");
    assert.match(ci, /^\s*-\s*run:\s*pnpm check:supply\b/m);
  });
});

describe("evaluateAdvisories y evaluateLicenses (casos borde)", () => {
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
          advisories: [
            { id: "GHSA-1111-2222-3333", package: "demo", reason: "Sin parche", expires },
          ],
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

  it("falla cerrado ante una gravedad desconocida y ante excepciones vencidas sin aviso activo", () => {
    const res = evaluateAdvisories(
      [
        {
          id: 9,
          module_name: "demo",
          severity: "emergency",
          title: "Gravedad nueva",
          findings: [],
        },
      ],
      {
        schemaVersion: 1,
        advisories: [
          {
            id: "GHSA-old-0000-0000",
            package: "otra",
            reason: "Ya resuelta",
            expires: "2026-10-01",
          },
        ],
        licenses: [],
      },
      "2026-11-19",
    );
    assert.equal(res.failures.length, 2);
    assert.ok(res.failures.some((f) => f.includes("Excepción de falla vencida")));
    assert.ok(res.failures.some((f) => f.includes("Falla emergency sobre el umbral")));
  });

  it("falla si el grupo de licencia no coincide con la licencia del paquete", () => {
    const res = evaluateLicenses(
      [{ name: "demo", versions: ["1.0.0"], license: "GPL-3.0-only", groupLicense: "MIT" }],
      { schemaVersion: 1, advisories: [], licenses: [] },
      "2026-11-19",
    );
    assert.equal(res.failures.length, 1);
    assert.match(res.failures[0], /Licencia inconsistente/);
  });
});

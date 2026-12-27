// Pruebas del generador de lista de componentes (SBOM CycloneDX 1.5 JSON), sin red y sin node_modules.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildNpmPurl,
  generateSbom,
  parsePnpmLockfile,
  splitPackageKey,
  sriToCycloneDxHash,
} from "./sbom.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT_PATH = fileURLToPath(new URL("./sbom.mjs", import.meta.url));

/** Cuenta las claves de la sección `packages:` de `pnpm-lock.yaml` de forma independiente al parser. */
function rawLockfilePackageKeys(lockText) {
  const lines = lockText.split(/\r?\n/);
  const start = lines.indexOf("packages:");
  assert.ok(start >= 0, "falta la sección packages: en pnpm-lock.yaml");
  const keys = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^[A-Za-z0-9_-]+:/.test(line)) break;
    const match = line.match(/^ {2}(\S.*):$/);
    if (match) {
      keys.push(match[1].replace(/^['"]|['"]$/g, ""));
    }
  }
  return keys;
}

describe("utilidades de SBOM", () => {
  it("separa claves simples, con ámbito y con URL sin perder la versión", () => {
    assert.deepEqual(splitPackageKey("zod@4.6.7"), { name: "zod", version: "4.6.7" });
    assert.deepEqual(splitPackageKey("'@alloc/quick-lru@5.3.0'"), {
      name: "@alloc/quick-lru",
      version: "5.3.0",
    });
    assert.deepEqual(splitPackageKey("paquete@https://ejemplo.invalid/paquete@1.0.0.tgz"), {
      name: "paquete",
      version: "https://ejemplo.invalid/paquete@1.0.0.tgz",
    });
  });

  it("construye PURL npm conforme al estándar", () => {
    assert.equal(buildNpmPurl("zod", "4.6.7"), "pkg:npm/zod@4.6.7");
    assert.equal(buildNpmPurl("@alloc/quick-lru", "5.3.0"), "pkg:npm/%40alloc/quick-lru@5.3.0");
  });

  it("convierte hashes SRI sha512 a hexadecimal para CycloneDX", () => {
    const raw = Buffer.from("ejemplo-hash-mixto", "utf8");
    const sri = `sha512-${raw.toString("base64")}`;
    assert.deepEqual(sriToCycloneDxHash(sri), {
      alg: "SHA-512",
      content: raw.toString("hex"),
    });
    assert.equal(sriToCycloneDxHash("md5-invalido"), null);
  });
});

describe("parsePnpmLockfile", () => {
  it("interpreta resoluciones de registro, tarball explícito, git y restricciones de plataforma", () => {
    const sample = [
      "lockfileVersion: '9.0'",
      "importers:",
      "  .:",
      "    dependencies:",
      "      paquete-a:",
      "        specifier: 1.0.0",
      "        version: 1.0.0",
      "packages:",
      "  'paquete-a@1.0.0':",
      "    resolution: {integrity: sha512-AQID}",
      "  '@ejemplo/nativo@2.0.0':",
      "    resolution: {tarball: https://registro.ejemplo.invalid/nativo-2.0.0.tgz}",
      "    os: [linux]",
      "    cpu:",
      "      - x64",
      "  'repo-git@0.1.0':",
      "    resolution: {type: git, repo: https://git.ejemplo.invalid/repo.git, commit: abc123}",
      "snapshots:",
      "  'paquete-a@1.0.0':",
      "    optionalDependencies:",
      "      '@ejemplo/nativo': 2.0.0",
    ].join("\n");

    const parsed = parsePnpmLockfile(sample);
    assert.equal(parsed.packages.size, 3);
    assert.deepEqual(parsed.packages.get("@ejemplo/nativo@2.0.0").os, ["linux"]);
    assert.deepEqual(parsed.packages.get("@ejemplo/nativo@2.0.0").cpu, ["x64"]);
    assert.equal(parsed.rootDirectDeps.has("paquete-a@1.0.0"), true);
    assert.equal(parsed.snapshotDeps.get("paquete-a@1.0.0").has("@ejemplo/nativo@2.0.0"), true);
  });

  it("falla cerrado si el lockfile está vacío o no trae paquetes", () => {
    assert.throws(() => parsePnpmLockfile(""), /vacío/);
    assert.throws(
      () => parsePnpmLockfile("lockfileVersion: '9.0'\npackages:\n"),
      /ninguna dependencia/,
    );
  });
});

describe("generateSbom sobre el pnpm-lock.yaml real del repositorio", () => {
  it("cubre cada paquete del lockfile con nombre, versión, licencia, origen y hash", () => {
    const lockText = readFileSync(join(REPO_ROOT, "pnpm-lock.yaml"), "utf8");
    const expectedKeys = rawLockfilePackageKeys(lockText);
    assert.ok(expectedKeys.length > 0);

    // Simula la salida de `pnpm licenses list --json` para correr sin node_modules en el job agnostic
    const syntheticByLicense = {
      MIT: expectedKeys.slice(0, 200).map((key) => {
        const { name, version } = splitPackageKey(key);
        return {
          name,
          versions: [version],
          license: "MIT",
          homepage: `https://ejemplo.invalid/${encodeURIComponent(name)}`,
        };
      }),
    };

    const bom = generateSbom({
      root: REPO_ROOT,
      lockfileText: lockText,
      licensesResult: { stdout: JSON.stringify(syntheticByLicense), exitCode: 0 },
      appVersion: "0.1.0-prueba",
      timestamp: "2026-11-19T12:00:00.000Z",
      serialNumber: "urn:uuid:00000000-0000-4000-8000-000000000001",
    });

    assert.equal(bom.bomFormat, "CycloneDX");
    assert.equal(bom.specVersion, "1.5");
    assert.equal(bom.version, 1);
    assert.equal(bom.metadata.component.name, "mixto");
    assert.equal(bom.metadata.component.version, "0.1.0-prueba");

    // Cobertura exacta 1 a 1 de todos los paquetes del lockfile
    const gotKeys = new Set(bom.components.map((c) => `${c.name}@${c.version}`));
    assert.equal(bom.components.length, expectedKeys.length);
    for (const key of expectedKeys) {
      assert.equal(gotKeys.has(key), true, `falta en el SBOM el paquete del lockfile: ${key}`);
    }

    // Cada componente trae purl, hash SHA-512 y referencia de origen (distribución)
    for (const comp of bom.components) {
      assert.equal(comp.type, "library");
      assert.ok(comp.purl.startsWith("pkg:npm/"), `purl inválido en ${comp.name}`);
      assert.ok(
        Array.isArray(comp.hashes) && comp.hashes.length > 0 && comp.hashes[0].alg === "SHA-512",
        `falta hash SHA-512 en ${comp.name}@${comp.version}`,
      );
      const dist = comp.externalReferences?.find((r) => r.type === "distribution");
      assert.ok(
        dist && /^https:\/\//.test(dist.url),
        `falta origen en ${comp.name}@${comp.version}`,
      );

      const isInstalled = comp.properties?.some(
        (p) => p.name === "mixto:installed" && p.value === "true",
      );
      if (isInstalled) {
        assert.deepEqual(comp.licenses, [{ expression: "MIT" }]);
      } else {
        assert.equal(comp.scope, "optional");
      }
    }

    // El grafo incluye la raíz y cada componente del lockfile
    assert.equal(bom.dependencies.length, expectedKeys.length + 1);
    assert.ok(bom.dependencies[0].dependsOn.length >= 30);
  });

  it("el comando sbom.mjs escribe un JSON CycloneDX 1.5 válido en la ruta indicada", () => {
    const dir = mkdtempSync(join(tmpdir(), "mixto-sbom-cli-"));
    try {
      const licFile = join(dir, "licenses.json");
      const outFile = join(dir, "salida", "sbom.cdx.json");
      writeFileSync(
        licFile,
        JSON.stringify({
          MIT: [{ name: "zod", versions: ["4.6.7"], license: "MIT" }],
        }),
      );
      const res = spawnSync(
        process.execPath,
        [SCRIPT_PATH, "--root", REPO_ROOT, "--licenses-file", licFile, "--out", outFile],
        { encoding: "utf8" },
      );
      assert.equal(res.status, 0, res.stderr);
      const written = JSON.parse(readFileSync(outFile, "utf8"));
      assert.equal(written.bomFormat, "CycloneDX");
      assert.equal(written.specVersion, "1.5");
      const zod = written.components.find((c) => c.name === "zod" && c.version === "4.6.7");
      assert.ok(zod, "falta zod@4.6.7 en el SBOM escrito");
      assert.deepEqual(zod.licenses, [{ expression: "MIT" }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

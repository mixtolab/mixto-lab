// Component list (SBOM) generator in CycloneDX 1.5 JSON format (line S4, ADR 0049).
// It reads all the dependencies resolved in `pnpm-lock.yaml` (direct, transitive and optional)
// and crosses in licenses and metadata of the installed dependencies (`pnpm licenses list --json`),
// without depending on third-party tools.
//
// Usage:
//   pnpm sbom                                    (writes dist/sbom.cdx.json)
//   pnpm sbom --out /path/sbom.cdx.json
//   pnpm sbom --stdout
//   node scripts/sbom.mjs [--root <dir>] [--version <v>] [--licenses-file <path>] [--timestamp <iso>]
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";
import { parseLicensesOutput, parseSpdxExpression } from "./check-supply.mjs";

const DEFAULT_REGISTRY = "https://registry.npmjs.org";

/** Removes single or double quotes around a YAML key. */
function unquote(value) {
  const s = value.trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1);
  }
  return s;
}

/**
 * Splits a `pnpm-lock.yaml` key (`@scope/pkg@1.2.3` or `pkg@1.2.3`) into `{ name, version }`.
 * It supports scoped names and versions with `@` (such as URLs or suffixes).
 */
export function splitPackageKey(rawKey) {
  const key = unquote(rawKey);
  const startAt = key.startsWith("@") ? key.indexOf("/") : 0;
  if (key.startsWith("@") && startAt <= 1) {
    throw new Error(`Invalid package key in pnpm-lock.yaml: "${rawKey}"`);
  }
  const at = key.indexOf("@", startAt > 0 ? startAt + 1 : 0);
  if (at <= 0 || at === key.length - 1) {
    throw new Error(`Package key without a version in pnpm-lock.yaml: "${rawKey}"`);
  }
  return {
    name: key.slice(0, at),
    version: key.slice(at + 1),
  };
}

/** Removes the peers suffix (`1.2.3(react@19.3.1)`) from a snapshot reference. */
function stripPeerSuffix(versionRef) {
  const s = unquote(versionRef);
  const idx = s.indexOf("(");
  return idx >= 0 ? s.slice(0, idx) : s;
}

/** Reads an inline YAML map such as `{integrity: sha512-..., tarball: ...}`. */
function parseInlineMap(text) {
  const inner = text.trim();
  if (!inner.startsWith("{") || !inner.endsWith("}")) return {};
  const body = inner.slice(1, -1).trim();
  if (!body) return {};
  const out = {};
  for (const part of body.split(",")) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const k = unquote(part.slice(0, colon));
    const v = unquote(part.slice(colon + 1));
    out[k] = v;
  }
  return out;
}

/** Reads an inline YAML list such as `[linux, darwin]`. */
function parseInlineList(text) {
  const inner = text.trim();
  if (!inner.startsWith("[") || !inner.endsWith("]")) return [];
  const body = inner.slice(1, -1).trim();
  if (!body) return [];
  return body
    .split(",")
    .map((item) => unquote(item))
    .filter(Boolean);
}

/** Turns an SRI hash (`sha512-<base64>`) into CycloneDX 1.5's `{ alg, content }` format. */
export function sriToCycloneDxHash(integrity) {
  if (typeof integrity !== "string") return null;
  const match = integrity.trim().match(/^(sha512|sha384|sha256|sha1)-([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const algMap = {
    sha512: "SHA-512",
    sha384: "SHA-384",
    sha256: "SHA-256",
    sha1: "SHA-1",
  };
  return {
    alg: algMap[match[1]],
    content: Buffer.from(match[2], "base64").toString("hex"),
  };
}

/** Builds a Package URL (purl) that follows the `pkg:npm` specification. */
export function buildNpmPurl(name, version) {
  const encodedName = name.startsWith("@")
    ? `%40${name.slice(1).split("/").map(encodeURIComponent).join("/")}`
    : encodeURIComponent(name);
  return `pkg:npm/${encodedName}@${encodeURIComponent(version)}`;
}

/** Reads the npm registry from `.npmrc` if configured, or uses the standard public registry. */
function readRegistry(root) {
  const npmrcPath = join(root, ".npmrc");
  if (!existsSync(npmrcPath)) return DEFAULT_REGISTRY;
  const text = readFileSync(npmrcPath, "utf8");
  const match = text.match(/^\s*registry\s*=\s*(\S+)\s*$/m);
  if (!match) return DEFAULT_REGISTRY;
  return match[1].replace(/\/+$/, "");
}

/** Works out the origin (distribution) URL of a lockfile package. */
function distributionUrlFor(pkg, registry) {
  if (pkg.resolution.tarball) return pkg.resolution.tarball;
  if (pkg.resolution.repo) {
    return pkg.resolution.commit
      ? `${pkg.resolution.repo}#${pkg.resolution.commit}`
      : pkg.resolution.repo;
  }
  if (pkg.resolution.directory) return `file:${pkg.resolution.directory}`;
  const unscoped = pkg.name.includes("/") ? pkg.name.split("/")[1] : pkg.name;
  return `${registry}/${pkg.name}/-/${unscoped}-${pkg.version}.tgz`;
}

/**
 * Parses `pnpm-lock.yaml` (v9) with no external dependencies.
 * It extracts `packages`, the direct links of `importers` and the graph of `snapshots`.
 */
export function parsePnpmLockfile(text) {
  if (typeof text !== "string" || !text.trim()) {
    throw new Error("pnpm-lock.yaml is empty.");
  }
  const lines = text.split(/\r?\n/);
  let section = null;
  let currentImporter = null;
  let currentImporterBlock = null;
  let currentImporterDep = null;
  let currentPkg = null;
  let currentPkgField = null;
  let currentSnapshotKey = null;
  let currentSnapshotBlock = null;

  const packages = new Map();
  const rootDirectDeps = new Set();
  const snapshotDeps = new Map();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith("#")) continue;

    // Level 0 section
    if (/^[A-Za-z0-9_-]+:/.test(line)) {
      const name = line.slice(0, line.indexOf(":")).trim();
      section = name;
      currentImporter = null;
      currentImporterBlock = null;
      currentImporterDep = null;
      currentPkg = null;
      currentPkgField = null;
      currentSnapshotKey = null;
      currentSnapshotBlock = null;
      continue;
    }

    if (section === "packages") {
      if (/^ {2}\S/.test(line) && line.trimEnd().endsWith(":")) {
        const rawKey = line.trim().slice(0, -1);
        const { name, version } = splitPackageKey(rawKey);
        const id = `${name}@${version}`;
        currentPkg = {
          id,
          name,
          version,
          resolution: {},
          os: [],
          cpu: [],
          deprecated: false,
        };
        packages.set(id, currentPkg);
        currentPkgField = null;
        continue;
      }
      if (!currentPkg) continue;

      const fieldMatch = line.match(/^ {4}([A-Za-z0-9_-]+):(.*)$/);
      if (fieldMatch) {
        const [, field, rest] = fieldMatch;
        const val = rest.trim();
        currentPkgField = field;
        if (field === "resolution" && val) {
          currentPkg.resolution = { ...currentPkg.resolution, ...parseInlineMap(val) };
        } else if (field === "os" && val) {
          currentPkg.os.push(...parseInlineList(val));
        } else if (field === "cpu" && val) {
          currentPkg.cpu.push(...parseInlineList(val));
        } else if (field === "deprecated" && val) {
          currentPkg.deprecated = true;
        }
        continue;
      }

      if (currentPkgField === "resolution") {
        const sub = line.match(/^ {6}([A-Za-z0-9_-]+):\s*(.+)$/);
        if (sub) currentPkg.resolution[sub[1]] = unquote(sub[2]);
      } else if (currentPkgField === "os" || currentPkgField === "cpu") {
        const item = line.match(/^ {6}-\s*(.+)$/);
        if (item) currentPkg[currentPkgField].push(unquote(item[1]));
      }
      continue;
    }

    if (section === "importers") {
      if (/^ {2}\S/.test(line) && line.trimEnd().endsWith(":")) {
        currentImporter = unquote(line.trim().slice(0, -1));
        currentImporterBlock = null;
        currentImporterDep = null;
        continue;
      }
      if (!currentImporter) continue;
      const blockMatch = line.match(
        /^ {4}(dependencies|devDependencies|optionalDependencies):\s*$/,
      );
      if (blockMatch) {
        currentImporterBlock = blockMatch[1];
        currentImporterDep = null;
        continue;
      }
      if (!currentImporterBlock) continue;
      const depMatch = line.match(/^ {6}(.+):\s*$/);
      if (depMatch) {
        currentImporterDep = unquote(depMatch[1]);
        continue;
      }
      if (currentImporterDep) {
        const verMatch = line.match(/^ {8}version:\s*(.+)$/);
        if (verMatch) {
          const ver = stripPeerSuffix(verMatch[1]);
          if (!ver.startsWith("link:")) {
            const targetId = ver.includes("@") ? ver : `${currentImporterDep}@${ver}`;
            rootDirectDeps.add(targetId);
          }
        }
      }
      continue;
    }

    if (section === "snapshots") {
      if (/^ {2}\S/.test(line)) {
        const colon = line.lastIndexOf(":");
        if (colon > 2) {
          const rawKey = unquote(line.slice(2, colon));
          const { name, version } = splitPackageKey(rawKey);
          const baseId = `${name}@${stripPeerSuffix(version)}`;
          currentSnapshotKey = baseId;
          if (!snapshotDeps.has(baseId)) snapshotDeps.set(baseId, new Set());
          currentSnapshotBlock = null;
        }
        continue;
      }
      if (!currentSnapshotKey) continue;
      const blockMatch = line.match(/^ {4}(dependencies|optionalDependencies):\s*$/);
      if (blockMatch) {
        currentSnapshotBlock = blockMatch[1];
        continue;
      }
      if (/^ {4}\S/.test(line)) {
        currentSnapshotBlock = null;
        continue;
      }
      if (currentSnapshotBlock) {
        const depMatch = line.match(/^ {6}([^:]+):\s*(.+)$/);
        if (depMatch) {
          const depName = unquote(depMatch[1]);
          const depVer = stripPeerSuffix(depMatch[2]);
          if (!depVer.startsWith("link:")) {
            const targetId = depVer.includes("@") ? depVer : `${depName}@${depVer}`;
            snapshotDeps.get(currentSnapshotKey).add(targetId);
          }
        }
      }
    }
  }

  if (packages.size === 0) {
    throw new Error("No dependency was found in the packages section of pnpm-lock.yaml.");
  }

  return { packages, rootDirectDeps, snapshotDeps };
}

/** Builds an index `name@version -> { license, homepage }` from the licenses output. */
function indexLicenses(licensedPackages) {
  const map = new Map();
  for (const pkg of licensedPackages) {
    for (const ver of pkg.versions) {
      map.set(`${pkg.name}@${ver}`, {
        license: pkg.license,
        homepage: pkg.homepage,
      });
    }
  }
  return map;
}

/** Formats CycloneDX 1.5's `licenses` field depending on whether it is a valid SPDX expression or text. */
function toCycloneDxLicenses(licenseText) {
  if (!licenseText) return undefined;
  const trimmed = licenseText.trim();
  if (!trimmed || trimmed.toLowerCase() === "unknown") return undefined;
  try {
    parseSpdxExpression(trimmed);
    return [{ expression: trimmed }];
  } catch {
    return [{ license: { name: trimmed } }];
  }
}

/** Generates the whole CycloneDX 1.5 JSON document for the monorepo. */
export function generateSbom({
  root,
  lockfileText = null,
  licensesResult = null,
  appVersion = null,
  timestamp = new Date().toISOString(),
  serialNumber = `urn:uuid:${randomUUID()}`,
}) {
  const lockPath = join(root, "pnpm-lock.yaml");
  const rawLock =
    lockfileText !== null
      ? lockfileText
      : existsSync(lockPath)
        ? readFileSync(lockPath, "utf8")
        : null;
  if (rawLock === null) {
    throw new Error("pnpm-lock.yaml is missing at the repository root.");
  }

  const rootPkgPath = join(root, "package.json");
  const rootPkg = existsSync(rootPkgPath) ? JSON.parse(readFileSync(rootPkgPath, "utf8")) : {};
  const appName = typeof rootPkg.name === "string" && rootPkg.name ? rootPkg.name : "mixto";
  const version = appVersion || (typeof rootPkg.version === "string" && rootPkg.version) || "0.0.0";

  const { packages, rootDirectDeps, snapshotDeps } = parsePnpmLockfile(rawLock);
  const registry = readRegistry(root);

  let licRaw = licensesResult;
  if (licRaw === null) {
    const proc = spawnSync("pnpm", ["licenses", "list", "--json"], {
      cwd: root,
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    licRaw = {
      stdout: proc.stdout ?? "",
      stderr: proc.stderr ?? "",
      exitCode: proc.status ?? 1,
      spawnError: proc.error ?? null,
    };
  }

  const parsedLic = parseLicensesOutput(licRaw);
  if (!parsedLic.ok) {
    throw new Error(parsedLic.message);
  }
  const licIndex = indexLicenses(parsedLic.packages);

  const rootRef = buildNpmPurl(appName, version);
  const purlById = new Map();
  const sortedEntries = [...packages.values()].sort((a, b) => a.id.localeCompare(b.id));

  for (const pkg of sortedEntries) {
    purlById.set(pkg.id, buildNpmPurl(pkg.name, pkg.version));
  }

  const components = sortedEntries.map((pkg) => {
    const purl = purlById.get(pkg.id);
    const meta = licIndex.get(pkg.id);
    const installed = meta !== undefined;
    const hash = sriToCycloneDxHash(pkg.resolution.integrity);
    const distUrl = distributionUrlFor(pkg, registry);

    const externalReferences = [{ type: "distribution", url: distUrl }];
    if (meta?.homepage) {
      externalReferences.push({ type: "website", url: meta.homepage });
    }

    const properties = [{ name: "mixto:installed", value: installed ? "true" : "false" }];
    if (pkg.os.length > 0) {
      properties.push({ name: "mixto:platform-os", value: pkg.os.join(",") });
    }
    if (pkg.cpu.length > 0) {
      properties.push({ name: "mixto:platform-cpu", value: pkg.cpu.join(",") });
    }

    const component = {
      type: "library",
      "bom-ref": purl,
      name: pkg.name,
      version: pkg.version,
      purl,
      scope: installed ? "required" : "optional",
    };

    if (hash) component.hashes = [hash];
    const licenses = meta ? toCycloneDxLicenses(meta.license) : undefined;
    if (licenses) component.licenses = licenses;
    component.externalReferences = externalReferences;
    component.properties = properties;
    return component;
  });

  const dependencies = [
    {
      ref: rootRef,
      dependsOn: [...rootDirectDeps]
        .map((id) => purlById.get(id))
        .filter(Boolean)
        .sort(),
    },
    ...sortedEntries.map((pkg) => {
      const deps = snapshotDeps.get(pkg.id) ?? new Set();
      return {
        ref: purlById.get(pkg.id),
        dependsOn: [...deps]
          .map((id) => purlById.get(id))
          .filter(Boolean)
          .sort(),
      };
    }),
  ];

  return {
    $schema: "http://cyclonedx.org/schema/bom-1.5.schema.json",
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber,
    version: 1,
    metadata: {
      timestamp,
      tools: {
        components: [
          {
            type: "application",
            name: "mixto-sbom",
            version: "1.0.0",
          },
        ],
      },
      component: {
        type: "application",
        "bom-ref": rootRef,
        name: appName,
        version,
      },
    },
    components,
    dependencies,
  };
}

function parseCliArgs(argv) {
  const opts = { stdout: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--stdout") {
      opts.stdout = true;
      continue;
    }
    if (
      arg === "--root" ||
      arg === "--out" ||
      arg === "--version" ||
      arg === "--licenses-file" ||
      arg === "--timestamp"
    ) {
      const value = argv[i + 1];
      if (!value) throw new Error(`The value of ${arg} is missing`);
      opts[arg.slice(2)] = value;
      i += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

if (calledDirectly(import.meta.url)) {
  const defaultRoot = fileURLToPath(new URL("..", import.meta.url));
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }

  const root = opts.root ?? defaultRoot;
  let licensesResult = null;
  if (opts["licenses-file"]) {
    licensesResult = {
      stdout: readFileSync(opts["licenses-file"], "utf8"),
      stderr: "",
      exitCode: 0,
    };
  }

  try {
    const bom = generateSbom({
      root,
      licensesResult,
      appVersion: opts.version ?? null,
      timestamp: opts.timestamp ?? new Date().toISOString(),
    });
    const json = `${JSON.stringify(bom, null, 2)}\n`;
    if (opts.stdout) {
      process.stdout.write(json);
    } else {
      const outPath = opts.out ?? join(root, "dist", "sbom.cdx.json");
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, json, "utf8");
      const installed = bom.components.filter((c) =>
        c.properties?.some((p) => p.name === "mixto:installed" && p.value === "true"),
      ).length;
      console.log(
        `CycloneDX 1.5 SBOM generated at ${relative(root, outPath) || outPath}: ${bom.components.length} components of the lockfile (${installed} installed on this platform).`,
      );
    }
  } catch (err) {
    console.error(`Error generating the SBOM: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

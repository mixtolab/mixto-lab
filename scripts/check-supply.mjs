// Dependency supply chain check (line S4, ADR 0049):
//   1. Pinned versions in every package.json of the monorepo (no ^, ~, * or ranges),
//      exact packageManager and save-exact=true in .npmrc.
//   2. Known vulnerabilities in direct and transitive dependencies (via `pnpm audit --json`),
//      blocking from the high/critical threshold, unless there is an exception in force with a reason and a date.
//      If the network is missing or the registry fails, it fails closed (it does not mistake "no network" for "no vulnerabilities").
//   3. Licenses of the installed dependencies (via `pnpm licenses list --json`) against the allowed
//      list derived from ADR 0002, unless there is an exception with a reason (and a date if it applies).
//
// Usage:
//   pnpm check:supply
//   node scripts/check-supply.mjs [--root <dir>] [--exceptions-file <path>]
//     [--audit-file <path>] [--audit-exit-code <n>] [--licenses-file <path>] [--today YYYY-MM-DD]
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

/** Severities that block the check by policy (ADR 0049). */
export const BLOCKING_SEVERITIES = new Set(["high", "critical"]);

/** All the recognised severities; any other one fails closed. */
export const KNOWN_SEVERITIES = new Set(["info", "low", "moderate", "high", "critical"]);

/** Time limits to fix each severity (days), used in the report's messages (ADR 0049). */
export const REMEDIATION_SLA = {
  critical: "48 horas",
  high: "7 days",
  moderate: "30 days",
  low: "90 days",
  info: "informativa",
};

/** The longest an exception for a blocking vulnerability may last, in days (ADR 0049). */
export const MAX_EXCEPTION_DAYS = { critical: 7, high: 14 };

/** Days from `today` to `date`, both as `YYYY-MM-DD`. */
function daysUntil(today, date) {
  return Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000);
}

/** Permissive licenses compatible with the repo's Apache-2.0 (ADR 0002 and ADR 0049). */
export const ALLOWED_LICENSES = new Set([
  "MIT",
  "MIT-0",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "ISC",
  "Unlicense",
  "CC0-1.0",
  "BlueOak-1.0.0",
  "Zlib",
]);

const EXACT_SEMVER =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const EXACT_PACKAGE_MANAGER = /^pnpm@\d+\.\d+\.\d+(?:\+sha\d+\.[0-9a-f]+)?$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SPDX_ID = /^[A-Za-z0-9.-]+\+?$/;
const DEP_BLOCKS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const ADVISORY_KEYS = new Set(["id", "package", "reason", "expires", "version"]);
const LICENSE_KEYS = new Set(["package", "license", "reason", "version", "expires"]);
const TOP_KEYS = new Set(["schemaVersion", "advisories", "licenses"]);

/** Checks that a `YYYY-MM-DD` date is a real day of the Gregorian calendar. */
export function isValidIsoDate(value) {
  if (typeof value !== "string") return false;
  const match = value.match(ISO_DATE);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

/** Current date in UTC in `YYYY-MM-DD` format. */
export function utcToday(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

/**
 * Parses an SPDX license expression (`MIT`, `MIT OR Apache-2.0`, `Apache-2.0 AND MIT`,
 * parentheses and `WITH`). Throws an error if the syntax is invalid or it is empty.
 * Precedence as in the SPDX specification: `WITH` > `AND` > `OR`.
 */
export function parseSpdxExpression(input) {
  if (typeof input !== "string") {
    throw new Error("the license is not text");
  }
  const trimmed = input.trim();
  if (!trimmed) throw new Error("the license is empty");

  const tokens = [];
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push(ch);
      i += 1;
      continue;
    }
    let end = i;
    while (end < trimmed.length && !/[\s()]/.test(trimmed[end])) end += 1;
    tokens.push(trimmed.slice(i, end));
    i = end;
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => {
    const t = tokens[pos];
    pos += 1;
    return t;
  };

  function parseOr() {
    let left = parseAnd();
    while (peek() === "OR") {
      consume();
      const right = parseAnd();
      left = { type: "OR", left, right };
    }
    return left;
  }

  function parseAnd() {
    let left = parseAtom();
    while (peek() === "AND") {
      consume();
      const right = parseAtom();
      left = { type: "AND", left, right };
    }
    return left;
  }

  function parseAtom() {
    const tok = peek();
    if (!tok) throw new Error(`incomplete SPDX expression: "${input}"`);
    if (tok === "(") {
      consume();
      const expr = parseOr();
      if (consume() !== ")") throw new Error(`missing closing parenthesis in "${input}"`);
      return expr;
    }
    if (tok === ")" || tok === "AND" || tok === "OR" || tok === "WITH") {
      throw new Error(`unexpected symbol "${tok}" in "${input}"`);
    }
    const id = consume();
    if (!SPDX_ID.test(id)) {
      throw new Error(`invalid SPDX identifier "${id}" in "${input}"`);
    }
    if (peek() === "WITH") {
      consume();
      const exc = consume();
      if (!exc || exc === "(" || exc === ")" || exc === "AND" || exc === "OR" || exc === "WITH") {
        throw new Error(`missing exception after WITH in "${input}"`);
      }
      if (!SPDX_ID.test(exc)) {
        throw new Error(`invalid SPDX exception "${exc}" in "${input}"`);
      }
      return { type: "LICENSE", id: `${id} WITH ${exc}` };
    }
    return { type: "LICENSE", id };
  }

  const ast = parseOr();
  if (pos !== tokens.length) {
    throw new Error(`leftover text "${tokens.slice(pos).join(" ")}" in "${input}"`);
  }
  return ast;
}

/** Evaluates an SPDX AST against a set of allowed licenses. */
function evaluateSpdxAst(node, allowed) {
  if (node.type === "LICENSE") return allowed.has(node.id);
  if (node.type === "OR") {
    return evaluateSpdxAst(node.left, allowed) || evaluateSpdxAst(node.right, allowed);
  }
  if (node.type === "AND") {
    return evaluateSpdxAst(node.left, allowed) && evaluateSpdxAst(node.right, allowed);
  }
  return false;
}

/**
 * Returns `true` only if `expression` is a valid SPDX expression that can be satisfied
 * exclusively with licenses from `allowed`. Any unknown or malformed value fails.
 */
export function isLicenseAllowed(expression, allowed = ALLOWED_LICENSES) {
  if (typeof expression !== "string") return false;
  const trimmed = expression.trim();
  if (!trimmed || trimmed.toLowerCase() === "unknown" || trimmed.toUpperCase() === "UNLICENSED") {
    return false;
  }
  try {
    const ast = parseSpdxExpression(trimmed);
    return evaluateSpdxAst(ast, allowed);
  } catch {
    return false;
  }
}

/** Checks that a package pattern in a license exception is specific and safe. */
function isValidLicensePackagePattern(pattern) {
  if (typeof pattern !== "string" || !pattern.trim()) return false;
  if (pattern === "*") return false;
  if (pattern.includes("*")) {
    // Only a suffix wildcard after a hyphen is allowed (`@img/sharp-libvips-*`, `lightningcss-*`).
    if (!pattern.endsWith("-*") || pattern.indexOf("*") !== pattern.length - 1) return false;
    const prefix = pattern.slice(0, -2);
    if (!prefix) return false;
    if (prefix.startsWith("@")) {
      const slash = prefix.indexOf("/");
      return slash > 1 && slash < prefix.length - 1;
    }
    return true;
  }
  return true;
}

/** Checks whether the package name `pkgName` matches an exact pattern or a `-*` prefix. */
export function matchesPackagePattern(pkgName, pattern) {
  if (pattern.endsWith("-*")) {
    return pkgName.startsWith(pattern.slice(0, -1));
  }
  return pkgName === pattern;
}

/** Validates the structure of the exceptions file (`scripts/supply-exceptions.json`). */
export function validateExceptions(raw) {
  const errors = [];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      errors: ["The exceptions file must be a JSON object."],
      data: null,
    };
  }
  for (const key of Object.keys(raw)) {
    if (!TOP_KEYS.has(key)) errors.push(`Unrecognised key in exceptions: "${key}".`);
  }
  if (raw.schemaVersion !== 1) {
    errors.push(
      `unsupported schemaVersion of exceptions: ${String(raw.schemaVersion)} (expected: 1).`,
    );
  }
  if (!Array.isArray(raw.advisories)) {
    errors.push('The "advisories" field of exceptions must be a list.');
  } else {
    raw.advisories.forEach((entry, idx) => {
      const tag = `advisories[${idx}]`;
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        errors.push(`${tag}: must be an object.`);
        return;
      }
      for (const k of Object.keys(entry)) {
        if (!ADVISORY_KEYS.has(k)) errors.push(`${tag}: unrecognised key "${k}".`);
      }
      if (typeof entry.id !== "string" || !entry.id.trim()) {
        errors.push(`${tag}: missing "id" (GHSA, CVE or numeric identifier).`);
      }
      if (typeof entry.package !== "string" || !entry.package.trim()) {
        errors.push(`${tag}: missing "package".`);
      }
      if (typeof entry.reason !== "string" || !entry.reason.trim()) {
        errors.push(`${tag}: missing "reason" (reason for the exception).`);
      }
      if (!isValidIsoDate(entry.expires)) {
        errors.push(
          `${tag}: "expires" must be a valid YYYY-MM-DD date (received: ${String(entry.expires)}).`,
        );
      }
      if (
        entry.version !== undefined &&
        (typeof entry.version !== "string" || !entry.version.trim())
      ) {
        errors.push(`${tag}: optional "version" must be a non-empty text.`);
      }
    });
  }

  if (!Array.isArray(raw.licenses)) {
    errors.push('The "licenses" field of exceptions must be a list.');
  } else {
    raw.licenses.forEach((entry, idx) => {
      const tag = `licenses[${idx}]`;
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        errors.push(`${tag}: must be an object.`);
        return;
      }
      for (const k of Object.keys(entry)) {
        if (!LICENSE_KEYS.has(k)) errors.push(`${tag}: unrecognised key "${k}".`);
      }
      if (!isValidLicensePackagePattern(entry.package)) {
        errors.push(
          `${tag}: "package" must be an exact name or a specific prefix ending in "-*" (received: ${String(entry.package)}).`,
        );
      }
      if (typeof entry.license !== "string" || !entry.license.trim()) {
        errors.push(`${tag}: missing "license".`);
      }
      if (typeof entry.reason !== "string" || !entry.reason.trim()) {
        errors.push(`${tag}: missing "reason" (reason for the exception).`);
      }
      if (
        entry.version !== undefined &&
        (typeof entry.version !== "string" || !entry.version.trim())
      ) {
        errors.push(`${tag}: optional "version" must be a non-empty text.`);
      }
      if (entry.expires !== undefined && !isValidIsoDate(entry.expires)) {
        errors.push(
          `${tag}: optional "expires" must be a valid YYYY-MM-DD date (received: ${String(entry.expires)}).`,
        );
      }
    });
  }

  if (errors.length > 0) return { ok: false, errors, data: null };
  return { ok: true, errors: [], data: raw };
}

/** Finds every `package.json` of the monorepo from `pnpm-workspace.yaml` (or `apps`/`packages`). */
export function discoverPackageJsonFiles(root) {
  const files = [];
  const rootPkg = join(root, "package.json");
  if (existsSync(rootPkg)) files.push(rootPkg);

  const wsFile = join(root, "pnpm-workspace.yaml");
  const groups = [];
  if (existsSync(wsFile)) {
    const text = readFileSync(wsFile, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*-\s*['"]?([^'"#\s]+?)['"]?\s*$/);
      if (match) groups.push(match[1]);
    }
  }
  const patterns = groups.length > 0 ? groups : ["apps/*", "packages/*"];
  const seen = new Set(files);

  for (const pattern of patterns) {
    if (pattern.endsWith("/*")) {
      const base = join(root, pattern.slice(0, -2));
      if (!existsSync(base) || !statSync(base).isDirectory()) continue;
      for (const name of readdirSync(base).sort()) {
        if (name.startsWith(".") || name === "node_modules") continue;
        const candidate = join(base, name, "package.json");
        if (existsSync(candidate) && !seen.has(candidate)) {
          seen.add(candidate);
          files.push(candidate);
        }
      }
    } else {
      const candidate = join(root, pattern, "package.json");
      if (existsSync(candidate) && !seen.has(candidate)) {
        seen.add(candidate);
        files.push(candidate);
      }
    }
  }
  return files;
}

/** What pnpm-workspace.yaml may bring without the check reviewing it: it pins no versions. */
const WORKSPACE_PLAIN_KEYS = new Set([
  "packages",
  "onlyBuiltDependencies",
  "ignoredBuiltDependencies",
  "neverBuiltDependencies",
]);

/** Each value of a package -> version map must be an exact version. */
function checkExactMap(file, label, map, errors) {
  if (map === null || typeof map !== "object" || Array.isArray(map)) {
    errors.push(`${file} (${label}): expected a map from package to exact version.`);
    return;
  }
  for (const [name, spec] of Object.entries(map)) {
    if (typeof spec !== "string" || !EXACT_SEMVER.test(spec)) {
      errors.push(
        `${file} (${label}): "${name}" uses "${String(spec)}" instead of an exact version.`,
      );
    }
  }
}

/**
 * Reader of the part of YAML that pnpm-workspace.yaml uses: maps by indentation, lists with a dash,
 * keys and values with or without quotes, comments. What it does not understand (inline braces or
 * brackets, anchors, `|` or `>` blocks, tabs, values over several lines, repeated keys) it rejects
 * with an error: it never lets it through without looking. Returns `{ value, errors }`.
 */
export function parseWorkspaceYaml(text) {
  const errors = [];
  const lines = [];
  text.split(/\r?\n/).forEach((raw, idx) => {
    const n = idx + 1;
    if (raw.trim() === "" || raw.trim().startsWith("#")) return;
    if (/^ *\t/.test(raw)) {
      errors.push(`line ${n}: tab in the indentation`);
      return;
    }
    const indent = raw.length - raw.trimStart().length;
    lines.push({ n, indent, text: raw.trim() });
  });

  /** Reads a scalar (with or without quotes) and returns the text, or `undefined` if it does not understand it. */
  function scalar(rest, n) {
    const first = rest[0];
    if (first === '"' || first === "'") {
      let out = "";
      let i = 1;
      for (; i < rest.length; i += 1) {
        const c = rest[i];
        if (first === "'" && c === "'") {
          if (rest[i + 1] === "'") {
            out += "'";
            i += 1;
            continue;
          }
          break;
        }
        if (first === '"' && c === "\\") {
          const next = rest[i + 1];
          if (next === '"' || next === "\\" || next === "/") {
            out += next;
            i += 1;
            continue;
          }
          errors.push(`line ${n}: unsupported escape in a quoted text`);
          return undefined;
        }
        if (first === '"' && c === '"') break;
        out += c;
      }
      if (i >= rest.length) {
        errors.push(`line ${n}: unclosed quotes`);
        return undefined;
      }
      const tail = rest.slice(i + 1);
      if (tail.trim() !== "" && !/^\s+#/.test(tail)) {
        errors.push(`line ${n}: text after the quotes`);
        return undefined;
      }
      return out;
    }
    if (/^[[{|>&*!%@`]/.test(rest) || rest === "-" || /^-\s/.test(rest) || /^\?\s/.test(rest)) {
      errors.push(`line ${n}: unsupported YAML form ("${rest.slice(0, 20)}")`);
      return undefined;
    }
    const plain = rest.replace(/\s+#.*$/, "").trimEnd();
    if (/:(\s|$)/.test(plain)) {
      errors.push(`line ${n}: two keys on one line or a loose ":"`);
      return undefined;
    }
    return plain;
  }

  /** Splits `key: rest`. The key may be quoted. */
  function splitKey(t, n) {
    let key;
    let after;
    if (t[0] === '"' || t[0] === "'") {
      const q = t[0];
      let i = 1;
      let out = "";
      for (; i < t.length; i += 1) {
        if (t[i] === q) {
          if (q === "'" && t[i + 1] === "'") {
            out += "'";
            i += 1;
            continue;
          }
          break;
        }
        if (q === '"' && t[i] === "\\") {
          errors.push(`line ${n}: unsupported escape in a key`);
          return undefined;
        }
        out += t[i];
      }
      if (i >= t.length) {
        errors.push(`line ${n}: unclosed quotes in the key`);
        return undefined;
      }
      key = out;
      after = t.slice(i + 1);
      if (!/^\s*:(\s|$)/.test(after)) {
        errors.push(`line ${n}: expected ":" after the key`);
        return undefined;
      }
      after = after.replace(/^\s*:/, "").trim();
    } else {
      const m = t.match(/^(.*?):(\s+(.*)|)$/);
      if (!m || m[1] === "") {
        errors.push(`line ${n}: not a "name: value" key ("${t.slice(0, 30)}")`);
        return undefined;
      }
      key = m[1].trim();
      if (/^[[{&*!?|>%@`]/.test(key)) {
        errors.push(`line ${n}: key with an unsupported YAML form ("${key}")`);
        return undefined;
      }
      after = (m[3] ?? "").trim();
    }
    return { key, after };
  }

  let pos = 0;
  function block(indent) {
    const line = lines[pos];
    if (!line) return null;
    if (line.text === "-" || line.text.startsWith("- ")) return sequence(line.indent);
    return mapping(indent);
  }

  function sequence(indent) {
    const out = [];
    while (pos < lines.length && lines[pos].indent === indent) {
      const line = lines[pos];
      if (!(line.text === "-" || line.text.startsWith("- "))) break;
      const rest = line.text.slice(1).trim();
      pos += 1;
      if (rest === "" || rest.startsWith("#")) {
        errors.push(`line ${line.n}: empty or nested list item, not supported`);
        continue;
      }
      const v = scalar(rest, line.n);
      if (v !== undefined) out.push(v);
      if (pos < lines.length && lines[pos].indent > indent) {
        errors.push(`line ${lines[pos].n}: value over several lines, not supported`);
        pos += 1;
      }
    }
    return out;
  }

  function mapping(indent) {
    const out = Object.create(null);
    while (pos < lines.length && lines[pos].indent === indent) {
      const line = lines[pos];
      if (line.text === "-" || line.text.startsWith("- ")) {
        errors.push(`line ${line.n}: list inside a map with no key`);
        pos += 1;
        continue;
      }
      pos += 1;
      const kv = splitKey(line.text, line.n);
      if (!kv) continue;
      if (kv.key in out) errors.push(`line ${line.n}: repeated key "${kv.key}"`);
      let value = null;
      if (kv.after === "" || kv.after.startsWith("#")) {
        const next = lines[pos];
        if (next && next.indent > indent) {
          value = block(next.indent);
        } else if (
          next &&
          next.indent === indent &&
          (next.text === "-" || next.text.startsWith("- "))
        ) {
          value = sequence(indent);
        }
      } else {
        const v = scalar(kv.after, line.n);
        if (v !== undefined) value = v;
        if (pos < lines.length && lines[pos].indent > indent) {
          errors.push(`line ${lines[pos].n}: value over several lines, not supported`);
          pos += 1;
        }
      }
      out[kv.key] = value;
    }
    if (pos < lines.length && lines[pos].indent > indent) {
      errors.push(`line ${lines[pos].n}: indentation that does not fit`);
      pos += 1;
    }
    return out;
  }

  let value = null;
  if (lines.length > 0) {
    value = block(lines[0].indent);
    while (pos < lines.length) {
      errors.push(`line ${lines[pos].n}: could not be read`);
      pos += 1;
    }
  }
  return { value, errors };
}

/**
 * Dependency patches (`pnpm patch`, ADR 0218): each one is for an exact version of a package (a
 * patch for a range would change code nobody reviewed) and lives in `patches/`, in the
 * repository, where it is reviewed like the rest of the code.
 */
function checkPatchedDependencies(root, file, map, errors) {
  if (map === null || typeof map !== "object" || Array.isArray(map)) {
    errors.push(`${file} (patchedDependencies): expected a map from package@version to patch.`);
    return;
  }
  for (const [target, patch] of Object.entries(map)) {
    const at = target.lastIndexOf("@");
    const version = at > 0 ? target.slice(at + 1) : "";
    if (!EXACT_SEMVER.test(version)) {
      errors.push(
        `${file} (patchedDependencies): "${target}" does not say an exact version of the package.`,
      );
    }
    if (
      typeof patch !== "string" ||
      !/^patches\/[^/]+\.patch$/.test(patch) ||
      !existsSync(join(root, patch))
    ) {
      errors.push(
        `${file} (patchedDependencies): the patch of "${target}" (${String(patch)}) is not a file in patches/.`,
      );
    }
  }
}

/**
 * pnpm settings that let the installation finish with a patch not applied: one of another version
 * (`allowUnusedPatches`) or one that does not fit (`ignorePatchFailures`, and its old name
 * `allowNonAppliedPatches`) are left as a warning and the library goes without the patch.
 */
const PATCH_ESCAPES = new Set([
  "allowUnusedPatches",
  "ignorePatchFailures",
  "allowNonAppliedPatches",
]);

/**
 * Reviews a field of pnpm's configuration (`pnpm-workspace.yaml` or the `pnpm` field of the root
 * `package.json`, since pnpm 10 reads both): exact versions, patches tied to a version and
 * nothing that lets a patch drop. A field the check does not know fails: it does not pass unreviewed.
 */
function checkPnpmSetting(root, name, key, val, errors) {
  if (WORKSPACE_PLAIN_KEYS.has(key)) return;
  if (key === "overrides" || key === "catalog") {
    checkExactMap(name, key, val ?? {}, errors);
  } else if (key === "patchedDependencies") {
    checkPatchedDependencies(root, name, val, errors);
  } else if (PATCH_ESCAPES.has(key)) {
    errors.push(
      `${name}: "${key}" lets the installation finish with a patch not applied and the dependency goes without the patch; it is not used (ADR 0218).`,
    );
  } else if (key === "catalogs") {
    if (val === null || typeof val !== "object" || Array.isArray(val)) {
      errors.push(`${name} (catalogs): expected a map of catalogs.`);
      return;
    }
    for (const [cat, entries] of Object.entries(val)) {
      checkExactMap(name, `catalogs.${cat}`, entries ?? {}, errors);
    }
  } else {
    errors.push(
      `${name}: the field "${key}" is not reviewed by check:supply; review it and add it to the check before using it.`,
    );
  }
}

/**
 * Reviews pnpm-workspace.yaml, where pnpm 10 reads `overrides`, the catalogs and the patches: every
 * version it pins must be exact, and a field the check does not know fails (it does not pass unreviewed).
 */
export function checkWorkspaceFile(root, errors) {
  const file = join(root, "pnpm-workspace.yaml");
  if (!existsSync(file)) return;
  const name = "pnpm-workspace.yaml";
  const { value, errors: parseErrors } = parseWorkspaceYaml(readFileSync(file, "utf8"));
  for (const e of parseErrors) {
    errors.push(
      `${name}: could not be read safely (${e}). It is rejected instead of being let through.`,
    );
  }
  if (parseErrors.length > 0) return;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    errors.push(`${name}: expected a map at the root.`);
    return;
  }
  for (const [key, val] of Object.entries(value)) {
    checkPnpmSetting(root, name, key, val, errors);
  }
}

/** Checks that all the external dependencies of the `package.json` files use exact versions. */
export function checkPinnedVersions(root) {
  const errors = [];
  const files = discoverPackageJsonFiles(root);
  let checkedDeps = 0;

  if (!existsSync(join(root, "pnpm-lock.yaml"))) {
    errors.push("pnpm-lock.yaml is missing at the root of the repository.");
  }

  const npmrcPath = join(root, ".npmrc");
  if (!existsSync(npmrcPath)) {
    errors.push(".npmrc is missing at the root of the repository (save-exact=true is required).");
  } else {
    const npmrc = readFileSync(npmrcPath, "utf8");
    if (!/^\s*save-exact\s*=\s*true\s*$/m.test(npmrc)) {
      errors.push(".npmrc must declare save-exact=true to pin new versions.");
    }
  }

  for (const file of files) {
    const rel = relative(root, file) || "package.json";
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      errors.push(`${rel}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
      continue;
    }

    if (rel === "package.json") {
      if (
        typeof pkg.packageManager !== "string" ||
        !EXACT_PACKAGE_MANAGER.test(pkg.packageManager)
      ) {
        errors.push(
          `${rel}: "packageManager" must pin an exact version of pnpm (received: ${String(pkg.packageManager)}).`,
        );
      }
    }

    for (const block of DEP_BLOCKS) {
      const deps = pkg[block];
      if (!deps || typeof deps !== "object") continue;
      for (const [name, spec] of Object.entries(deps)) {
        if (typeof spec !== "string") {
          errors.push(`${rel} (${block}): "${name}" has an invalid version.`);
          continue;
        }
        if (spec.startsWith("workspace:")) {
          if (!name.startsWith("@mixto/")) {
            errors.push(
              `${rel} (${block}): "${name}" uses "${spec}" but it is not an internal package.`,
            );
          }
          continue;
        }
        checkedDeps += 1;
        if (!EXACT_SEMVER.test(spec)) {
          errors.push(
            `${rel} (${block}): "${name}" uses "${spec}" instead of an exact version (no ^, ~, * or ranges).`,
          );
        }
      }
    }

    // pnpm 10 also reads its configuration from the `pnpm` field of the root package.json: the same
    // rules as in pnpm-workspace.yaml go there (a patch with no version or a setting that lets a
    // patch drop would get through here without notice).
    if (rel === "package.json" && pkg.pnpm !== undefined) {
      if (pkg.pnpm === null || typeof pkg.pnpm !== "object" || Array.isArray(pkg.pnpm)) {
        errors.push(`${rel} (pnpm): expected a map.`);
      } else {
        for (const [key, val] of Object.entries(pkg.pnpm)) {
          // `overrides` is looked at below, with the other two places pnpm reads them from.
          if (key !== "overrides") checkPnpmSetting(root, `${rel} (pnpm)`, key, val, errors);
        }
      }
    }

    // pnpm reads `override` entries from three places of package.json; all of them are looked at, not the first.
    const overrideBlocks = [
      ["pnpm.overrides", pkg.pnpm?.overrides],
      ["overrides", pkg.overrides],
      ["resolutions", pkg.resolutions],
    ];
    for (const [label, overrides] of overrideBlocks) {
      if (overrides === undefined) continue;
      checkExactMap(rel, label, overrides, errors);
    }
  }

  checkWorkspaceFile(root, errors);

  return { files: files.length, checkedDeps, errors };
}

/**
 * Interprets the raw output of `pnpm audit --json`.
 * Fails closed if the command did not return a valid answer from the registry (for example with no network).
 */
export function parseAuditOutput({ stdout, stderr = "", exitCode = 0, spawnError = null }) {
  if (spawnError) {
    return {
      ok: false,
      unavailable: true,
      message: `Could not run pnpm audit (${spawnError.message}). This does NOT mean there are no vulnerabilities.`,
      advisories: [],
    };
  }
  const text = String(stdout ?? "").trim();
  if (!text) {
    const detail = String(stderr ?? "").trim();
    return {
      ok: false,
      unavailable: true,
      message: `Could not query the database of known vulnerabilities (empty output${detail ? `: ${detail}` : ""}). With no network the check cannot be taken as passed.`,
      advisories: [],
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const snippet = text.split(/\r?\n/).slice(0, 3).join(" | ");
    return {
      ok: false,
      unavailable: true,
      message: `Could not query the database of known vulnerabilities (non-JSON answer from the registry: ${snippet}). With no network or on a registry error, this does NOT mean there are no vulnerabilities.`,
      advisories: [],
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      unavailable: true,
      message:
        "The answer of pnpm audit does not have the expected format. This does NOT mean there are no vulnerabilities.",
      advisories: [],
    };
  }

  if (parsed.error) {
    const code = parsed.error.code ? `${parsed.error.code}: ` : "";
    const msg = parsed.error.message ?? JSON.stringify(parsed.error);
    return {
      ok: false,
      unavailable: true,
      message: `Could not query the database of known vulnerabilities for lack of network or a registry failure (${code}${msg}). This does NOT mean there are no vulnerabilities.`,
      advisories: [],
    };
  }

  if (
    typeof parsed.advisories !== "object" ||
    parsed.advisories === null ||
    Array.isArray(parsed.advisories) ||
    typeof parsed.metadata !== "object" ||
    parsed.metadata === null
  ) {
    return {
      ok: false,
      unavailable: true,
      message:
        "The answer of pnpm audit brings neither the vulnerabilities block nor metadata. This does NOT mean there are no vulnerabilities.",
      advisories: [],
    };
  }

  const advisories = Object.values(parsed.advisories);
  if (exitCode !== 0 && advisories.length === 0) {
    const detail = String(stderr ?? "").trim();
    return {
      ok: false,
      unavailable: true,
      message: `pnpm audit exited with code ${exitCode} without delivering vulnerabilities${detail ? ` (${detail})` : ""}. This does NOT mean there are no vulnerabilities.`,
      advisories: [],
    };
  }

  return { ok: true, unavailable: false, message: null, advisories, metadata: parsed.metadata };
}

/** Checks whether a vulnerability exception matches a specific advisory of `pnpm audit`. */
function matchesAdvisoryException(advisory, exc) {
  if (exc.package !== advisory.module_name) return false;
  const ids = new Set();
  if (advisory.github_advisory_id) ids.add(String(advisory.github_advisory_id));
  if (advisory.id !== undefined && advisory.id !== null) ids.add(String(advisory.id));
  if (Array.isArray(advisory.cves)) {
    for (const cve of advisory.cves) ids.add(String(cve));
  }
  if (!ids.has(exc.id)) return false;

  if (exc.version !== undefined) {
    const findings = Array.isArray(advisory.findings) ? advisory.findings : [];
    if (findings.length === 0) return false;
    return findings.every((f) => String(f.version) === exc.version);
  }
  return true;
}

/** Evaluates the known vulnerabilities against the policy threshold and the exceptions in force. */
export function evaluateAdvisories(advisories, exceptions, today) {
  const failures = [];
  const warnings = [];
  const excepted = [];
  const expiredExceptions = [];

  for (const exc of exceptions.advisories) {
    if (today > exc.expires) {
      expiredExceptions.push(
        `Expired vulnerability exception: ${exc.id} in "${exc.package}" expired on ${exc.expires} (today is ${today}). Recorded reason: ${exc.reason}`,
      );
    }
  }

  for (const adv of advisories) {
    const severity = typeof adv.severity === "string" ? adv.severity.toLowerCase() : "unknown";
    const id = adv.github_advisory_id || (Array.isArray(adv.cves) && adv.cves[0]) || String(adv.id);
    const pkg = adv.module_name ?? "(desconocido)";
    const versions = Array.isArray(adv.findings)
      ? [...new Set(adv.findings.map((f) => f.version).filter(Boolean))].join(", ")
      : "";
    const paths = Array.isArray(adv.findings)
      ? adv.findings.flatMap((f) => (Array.isArray(f.paths) ? f.paths : [])).slice(0, 3)
      : [];
    const title = adv.title ?? "Untitled vulnerability";
    const where = `${pkg}${versions ? `@${versions}` : ""}`;
    const pathNote = paths.length > 0 ? ` [${paths.join("; ")}]` : "";

    const isBlocking = !KNOWN_SEVERITIES.has(severity) || BLOCKING_SEVERITIES.has(severity);
    if (!isBlocking) {
      const sla = REMEDIATION_SLA[severity] ?? "as the policy says";
      warnings.push(
        `Advisory (${severity}, time limit ${sla}): ${id} in ${where} — ${title}${pathNote}`,
      );
      continue;
    }

    const matching = exceptions.advisories.filter((exc) => matchesAdvisoryException(adv, exc));
    // An unknown severity is treated as the strictest.
    const maxDays = MAX_EXCEPTION_DAYS[severity] ?? MAX_EXCEPTION_DAYS.critical;
    const current = matching.filter((exc) => today <= exc.expires);
    const active = current.find((exc) => daysUntil(today, exc.expires) <= maxDays);
    if (!active && current[0]) {
      failures.push(
        `Vulnerability ${severity} with an exception longer than allowed (${maxDays} days; it expires on ${current[0].expires}, today is ${today}): ${id} in ${where} — ${title}${pathNote}`,
      );
      continue;
    }
    if (active) {
      excepted.push(
        `Exception in force until ${active.expires}: ${id} (${severity}) in ${where} — ${active.reason}`,
      );
      continue;
    }

    const expired = matching.find((exc) => today > exc.expires);
    if (expired) {
      failures.push(
        `Vulnerability ${severity} with an expired exception (${expired.expires}): ${id} in ${where} — ${title}${pathNote}`,
      );
      continue;
    }

    const sla = REMEDIATION_SLA[severity] ?? "inmediata";
    failures.push(
      `Vulnerability ${severity} over the threshold (time limit ${sla}): ${id} in ${where} — ${title}${pathNote}`,
    );
  }

  return {
    failures: [...expiredExceptions, ...failures],
    warnings,
    excepted,
  };
}

/** Interprets the output of `pnpm licenses list --json`. */
export function parseLicensesOutput({ stdout, stderr = "", exitCode = 0, spawnError = null }) {
  if (spawnError) {
    return {
      ok: false,
      message: `Could not run pnpm licenses list (${spawnError.message}).`,
      packages: [],
    };
  }
  const text = String(stdout ?? "").trim();
  if (exitCode !== 0 || !text) {
    const detail = String(stderr ?? "").trim() || text;
    return {
      ok: false,
      message: `Could not read the installed licenses (code ${exitCode}${detail ? `: ${detail}` : ""}). Run pnpm install --frozen-lockfile first.`,
      packages: [],
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      message: "The output of pnpm licenses list is not valid JSON.",
      packages: [],
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      message: "The output of pnpm licenses list does not have the expected format.",
      packages: [],
    };
  }

  const packages = [];
  for (const [groupLicense, entries] of Object.entries(parsed)) {
    if (!Array.isArray(entries)) {
      return {
        ok: false,
        message: `Invalid format in licenses for "${groupLicense}".`,
        packages: [],
      };
    }
    for (const entry of entries) {
      if (!entry || typeof entry !== "object" || typeof entry.name !== "string") {
        return {
          ok: false,
          message: `Invalid package entry under license "${groupLicense}".`,
          packages: [],
        };
      }
      const versions =
        Array.isArray(entry.versions) && entry.versions.length > 0
          ? entry.versions.map(String)
          : ["(no version)"];
      const license = typeof entry.license === "string" ? entry.license : groupLicense;
      packages.push({
        name: entry.name,
        versions,
        license: license.trim(),
        groupLicense: groupLicense.trim(),
        homepage: typeof entry.homepage === "string" ? entry.homepage : undefined,
        paths: Array.isArray(entry.paths) ? entry.paths : [],
      });
    }
  }

  if (packages.length === 0) {
    return {
      ok: false,
      message:
        "No installed dependencies were found when reviewing licenses. Run pnpm install --frozen-lockfile first.",
      packages: [],
    };
  }

  return { ok: true, message: null, packages };
}

/** Evaluates each package's licenses against the allowed list and the exceptions. */
export function evaluateLicenses(packages, exceptions, today) {
  const failures = [];
  const excepted = [];
  const expiredExceptions = [];

  for (const exc of exceptions.licenses) {
    if (exc.expires !== undefined && today > exc.expires) {
      expiredExceptions.push(
        `Expired license exception: "${exc.package}" (${exc.license}) expired on ${exc.expires} (today is ${today}). Recorded reason: ${exc.reason}`,
      );
    }
  }

  for (const pkg of packages) {
    const versionList = pkg.versions.join(", ");
    if (pkg.license !== pkg.groupLicense) {
      failures.push(
        `Inconsistent license in ${pkg.name}@${versionList}: group "${pkg.groupLicense}" vs package "${pkg.license}".`,
      );
      continue;
    }

    if (isLicenseAllowed(pkg.license)) continue;

    const matching = exceptions.licenses.filter((exc) => {
      if (!matchesPackagePattern(pkg.name, exc.package)) return false;
      if (exc.license.trim() !== pkg.license) return false;
      if (exc.version !== undefined) {
        return pkg.versions.every((v) => v === exc.version);
      }
      return true;
    });

    const active = matching.find((exc) => exc.expires === undefined || today <= exc.expires);
    if (active) {
      const until = active.expires ? ` (in force until ${active.expires})` : "";
      excepted.push(
        `License exception${until}: ${pkg.name}@${versionList} [${pkg.license}] — ${active.reason}`,
      );
      continue;
    }

    const expired = matching.find((exc) => exc.expires !== undefined && today > exc.expires);
    if (expired) {
      failures.push(
        `License not allowed with an expired exception (${expired.expires}): ${pkg.name}@${versionList} has "${pkg.license || "(empty)"}".`,
      );
      continue;
    }

    failures.push(
      `License not allowed or unknown: ${pkg.name}@${versionList} has "${pkg.license || "(empty)"}".`,
    );
  }

  return {
    failures: [...expiredExceptions, ...failures],
    excepted,
  };
}

/** Runs the whole check with real or injected data (for tests with no network). */
export function runSupplyCheck({
  root,
  exceptionsPath = join(root, "scripts", "supply-exceptions.json"),
  auditResult = null,
  licensesResult = null,
  today = utcToday(),
}) {
  if (!isValidIsoDate(today)) {
    return {
      ok: false,
      errors: [`Invalid evaluation date: "${today}" (use YYYY-MM-DD).`],
      warnings: [],
      excepted: [],
      summary: null,
    };
  }

  const errors = [];
  const warnings = [];
  const excepted = [];

  // 1. Pinned versions
  const pinned = checkPinnedVersions(root);
  errors.push(...pinned.errors);

  // 2. Exceptions
  let exceptions = null;
  if (!existsSync(exceptionsPath)) {
    errors.push(
      `The exceptions file is missing: ${relative(root, exceptionsPath) || exceptionsPath}`,
    );
  } else {
    try {
      const raw = JSON.parse(readFileSync(exceptionsPath, "utf8"));
      const validated = validateExceptions(raw);
      if (!validated.ok) errors.push(...validated.errors);
      else exceptions = validated.data;
    } catch (err) {
      errors.push(
        `Could not read the exceptions file (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
  }

  // 3. Known vulnerabilities
  let auditRaw = auditResult;
  if (auditRaw === null) {
    const proc = spawnSync("pnpm", ["audit", "--json"], {
      cwd: root,
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    auditRaw = {
      stdout: proc.stdout ?? "",
      stderr: proc.stderr ?? "",
      exitCode: proc.status ?? 1,
      spawnError: proc.error ?? null,
    };
  }
  const parsedAudit = parseAuditOutput(auditRaw);
  if (!parsedAudit.ok) {
    errors.push(parsedAudit.message);
  } else if (exceptions) {
    const evalAdv = evaluateAdvisories(parsedAudit.advisories, exceptions, today);
    errors.push(...evalAdv.failures);
    warnings.push(...evalAdv.warnings);
    excepted.push(...evalAdv.excepted);
  }

  // 4. Licenses
  let licensesRaw = licensesResult;
  if (licensesRaw === null) {
    const proc = spawnSync("pnpm", ["licenses", "list", "--json"], {
      cwd: root,
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    licensesRaw = {
      stdout: proc.stdout ?? "",
      stderr: proc.stderr ?? "",
      exitCode: proc.status ?? 1,
      spawnError: proc.error ?? null,
    };
  }
  const parsedLic = parseLicensesOutput(licensesRaw);
  if (!parsedLic.ok) {
    errors.push(parsedLic.message);
  } else if (exceptions) {
    const evalLic = evaluateLicenses(parsedLic.packages, exceptions, today);
    errors.push(...evalLic.failures);
    excepted.push(...evalLic.excepted);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    excepted,
    summary: {
      packageFiles: pinned.files,
      pinnedDependencies: pinned.checkedDeps,
      advisoriesCount: parsedAudit.ok ? parsedAudit.advisories.length : null,
      licensedPackagesCount: parsedLic.ok ? parsedLic.packages.length : null,
      today,
    },
  };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (
      arg === "--root" ||
      arg === "--exceptions-file" ||
      arg === "--audit-file" ||
      arg === "--audit-exit-code" ||
      arg === "--licenses-file" ||
      arg === "--today"
    ) {
      const value = argv[i + 1];
      if (!value) throw new Error(`Missing the value of ${arg}`);
      opts[arg.slice(2)] = value;
      i += 1;
    } else {
      throw new Error(`Unrecognised option: ${arg}`);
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
  const exceptionsPath = opts["exceptions-file"] ?? join(root, "scripts", "supply-exceptions.json");
  let auditResult = null;
  if (opts["audit-file"]) {
    const exitCode = opts["audit-exit-code"] !== undefined ? Number(opts["audit-exit-code"]) : 0;
    if (!Number.isInteger(exitCode)) {
      console.error(`--audit-exit-code must be an integer (received: ${opts["audit-exit-code"]})`);
      process.exit(2);
    }
    auditResult = { stdout: readFileSync(opts["audit-file"], "utf8"), stderr: "", exitCode };
  }
  let licensesResult = null;
  if (opts["licenses-file"]) {
    licensesResult = {
      stdout: readFileSync(opts["licenses-file"], "utf8"),
      stderr: "",
      exitCode: 0,
    };
  }

  const result = runSupplyCheck({
    root,
    exceptionsPath,
    auditResult,
    licensesResult,
    today: opts.today ?? utcToday(),
  });

  if (result.warnings.length > 0) {
    console.warn(
      `Dependency supply chain notices:\n${result.warnings.map((w) => `  - ${w}`).join("\n")}`,
    );
  }
  if (result.excepted.length > 0) {
    console.log(`Exceptions applied:\n${result.excepted.map((e) => `  - ${e}`).join("\n")}`);
  }
  if (!result.ok) {
    console.error(
      `The dependency supply chain check failed:\n${result.errors.map((e) => `  - ${e}`).join("\n")}`,
    );
    process.exit(1);
  }
  const advWord = result.summary.advisoriesCount === 1 ? "advisory" : "advisories";
  console.log(
    `Dependency supply chain green: ${result.summary.pinnedDependencies} dependencies pinned in ${result.summary.packageFiles} manifests, ${result.summary.licensedPackagesCount} packages reviewed by license, ${result.summary.advisoriesCount} ${advWord} in the audit (threshold: high/critical).`,
  );
}

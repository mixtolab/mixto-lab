// Control de la cadena de dependencias (línea S4, ADR 0049):
//   1. Versiones fijadas en todos los package.json del monorepo (sin ^, ~, * ni rangos),
//      packageManager exacto y save-exact=true en .npmrc.
//   2. Fallas conocidas en dependencias directas y transitivas (vía `pnpm audit --json`),
//      bloqueando en umbral high/critical, salvo excepción vigente con razón y fecha.
//      Si falta la red o falla el registro, falla cerrado (no confunde "sin red" con "sin fallas").
//   3. Licencias de dependencias instaladas (vía `pnpm licenses list --json`) frente a la lista
//      permitida derivada del ADR 0002, salvo excepción con razón (y fecha si aplica).
//
// Uso:
//   pnpm check:supply
//   node scripts/check-supply.mjs [--root <dir>] [--exceptions-file <ruta>]
//     [--audit-file <ruta>] [--audit-exit-code <n>] [--licenses-file <ruta>] [--today YYYY-MM-DD]
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

/** Gravedades que bloquean el control por política (ADR 0049). */
export const BLOCKING_SEVERITIES = new Set(["high", "critical"]);

/** Todas las gravedades reconocidas; cualquier otra falla cerrada. */
export const KNOWN_SEVERITIES = new Set(["info", "low", "moderate", "high", "critical"]);

/** Plazos de corrección por gravedad (días), usados en los mensajes del informe (ADR 0049). */
export const REMEDIATION_SLA = {
  critical: "48 horas",
  high: "7 días",
  moderate: "30 días",
  low: "90 días",
  info: "informativa",
};

/** The longest an exception for a blocking vulnerability may last, in days (ADR 0049). */
export const MAX_EXCEPTION_DAYS = { critical: 7, high: 14 };

/** Days from `today` to `date`, both as `YYYY-MM-DD`. */
function daysUntil(today, date) {
  return Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000);
}

/** Licencias permisivas compatibles con la Apache-2.0 del repo (ADR 0002 y ADR 0049). */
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

/** Comprueba que una fecha `YYYY-MM-DD` sea un día real del calendario gregoriano. */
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

/** Fecha actual en UTC con formato `YYYY-MM-DD`. */
export function utcToday(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

/**
 * Analiza una expresión de licencia SPDX (`MIT`, `MIT OR Apache-2.0`, `Apache-2.0 AND MIT`,
 * paréntesis y `WITH`). Lanza un error si la sintaxis es inválida o está vacía.
 * Precedencia según especificación SPDX: `WITH` > `AND` > `OR`.
 */
export function parseSpdxExpression(input) {
  if (typeof input !== "string") {
    throw new Error("la licencia no es texto");
  }
  const trimmed = input.trim();
  if (!trimmed) throw new Error("la licencia está vacía");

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
    if (!tok) throw new Error(`expresión SPDX incompleta: "${input}"`);
    if (tok === "(") {
      consume();
      const expr = parseOr();
      if (consume() !== ")") throw new Error(`falta paréntesis de cierre en "${input}"`);
      return expr;
    }
    if (tok === ")" || tok === "AND" || tok === "OR" || tok === "WITH") {
      throw new Error(`símbolo inesperado "${tok}" en "${input}"`);
    }
    const id = consume();
    if (!SPDX_ID.test(id)) {
      throw new Error(`identificador SPDX inválido "${id}" en "${input}"`);
    }
    if (peek() === "WITH") {
      consume();
      const exc = consume();
      if (!exc || exc === "(" || exc === ")" || exc === "AND" || exc === "OR" || exc === "WITH") {
        throw new Error(`falta la excepción tras WITH en "${input}"`);
      }
      if (!SPDX_ID.test(exc)) {
        throw new Error(`excepción SPDX inválida "${exc}" en "${input}"`);
      }
      return { type: "LICENSE", id: `${id} WITH ${exc}` };
    }
    return { type: "LICENSE", id };
  }

  const ast = parseOr();
  if (pos !== tokens.length) {
    throw new Error(`texto sobrante "${tokens.slice(pos).join(" ")}" en "${input}"`);
  }
  return ast;
}

/** Evalúa un AST SPDX frente a un conjunto de licencias permitidas. */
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
 * Devuelve `true` solo si `expression` es una expresión SPDX válida que puede cumplirse
 * exclusivamente con licencias de `allowed`. Cualquier valor desconocido o mal formado falla.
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

/** Comprueba que un patrón de paquete en una excepción de licencia sea específico y seguro. */
function isValidLicensePackagePattern(pattern) {
  if (typeof pattern !== "string" || !pattern.trim()) return false;
  if (pattern === "*") return false;
  if (pattern.includes("*")) {
    // Solo se permite comodín de sufijo tras guion (`@img/sharp-libvips-*`, `lightningcss-*`).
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

/** Comprueba si el nombre de paquete `pkgName` calza con un patrón exacto o prefijo `-*`. */
export function matchesPackagePattern(pkgName, pattern) {
  if (pattern.endsWith("-*")) {
    return pkgName.startsWith(pattern.slice(0, -1));
  }
  return pkgName === pattern;
}

/** Valida la estructura del archivo de excepciones (`scripts/supply-exceptions.json`). */
export function validateExceptions(raw) {
  const errors = [];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      errors: ["El archivo de excepciones debe ser un objeto JSON."],
      data: null,
    };
  }
  for (const key of Object.keys(raw)) {
    if (!TOP_KEYS.has(key)) errors.push(`Clave no reconocida en excepciones: "${key}".`);
  }
  if (raw.schemaVersion !== 1) {
    errors.push(
      `schemaVersion de excepciones no soportada: ${String(raw.schemaVersion)} (esperada: 1).`,
    );
  }
  if (!Array.isArray(raw.advisories)) {
    errors.push('El campo "advisories" de excepciones debe ser una lista.');
  } else {
    raw.advisories.forEach((entry, idx) => {
      const tag = `advisories[${idx}]`;
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        errors.push(`${tag}: debe ser un objeto.`);
        return;
      }
      for (const k of Object.keys(entry)) {
        if (!ADVISORY_KEYS.has(k)) errors.push(`${tag}: clave no reconocida "${k}".`);
      }
      if (typeof entry.id !== "string" || !entry.id.trim()) {
        errors.push(`${tag}: falta "id" (identificador GHSA, CVE o numérico).`);
      }
      if (typeof entry.package !== "string" || !entry.package.trim()) {
        errors.push(`${tag}: falta "package".`);
      }
      if (typeof entry.reason !== "string" || !entry.reason.trim()) {
        errors.push(`${tag}: falta "reason" (razón de la excepción).`);
      }
      if (!isValidIsoDate(entry.expires)) {
        errors.push(
          `${tag}: "expires" debe ser una fecha válida YYYY-MM-DD (recibido: ${String(entry.expires)}).`,
        );
      }
      if (
        entry.version !== undefined &&
        (typeof entry.version !== "string" || !entry.version.trim())
      ) {
        errors.push(`${tag}: "version" opcional debe ser un texto no vacío.`);
      }
    });
  }

  if (!Array.isArray(raw.licenses)) {
    errors.push('El campo "licenses" de excepciones debe ser una lista.');
  } else {
    raw.licenses.forEach((entry, idx) => {
      const tag = `licenses[${idx}]`;
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        errors.push(`${tag}: debe ser un objeto.`);
        return;
      }
      for (const k of Object.keys(entry)) {
        if (!LICENSE_KEYS.has(k)) errors.push(`${tag}: clave no reconocida "${k}".`);
      }
      if (!isValidLicensePackagePattern(entry.package)) {
        errors.push(
          `${tag}: "package" debe ser un nombre exacto o un prefijo específico acabado en "-*" (recibido: ${String(entry.package)}).`,
        );
      }
      if (typeof entry.license !== "string" || !entry.license.trim()) {
        errors.push(`${tag}: falta "license".`);
      }
      if (typeof entry.reason !== "string" || !entry.reason.trim()) {
        errors.push(`${tag}: falta "reason" (razón de la excepción).`);
      }
      if (
        entry.version !== undefined &&
        (typeof entry.version !== "string" || !entry.version.trim())
      ) {
        errors.push(`${tag}: "version" opcional debe ser un texto no vacío.`);
      }
      if (entry.expires !== undefined && !isValidIsoDate(entry.expires)) {
        errors.push(
          `${tag}: "expires" opcional debe ser una fecha válida YYYY-MM-DD (recibido: ${String(entry.expires)}).`,
        );
      }
    });
  }

  if (errors.length > 0) return { ok: false, errors, data: null };
  return { ok: true, errors: [], data: raw };
}

/** Descubre todos los `package.json` del monorepo a partir de `pnpm-workspace.yaml` (o `apps`/`packages`). */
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

/** Lo que pnpm-workspace.yaml puede traer sin que el control lo revise: no fija versiones. */
const WORKSPACE_PLAIN_KEYS = new Set([
  "packages",
  "onlyBuiltDependencies",
  "ignoredBuiltDependencies",
  "neverBuiltDependencies",
]);

/** Cada valor de un mapa de paquete -> versión debe ser una versión exacta. */
function checkExactMap(file, label, map, errors) {
  if (map === null || typeof map !== "object" || Array.isArray(map)) {
    errors.push(`${file} (${label}): se esperaba un mapa de paquete a versión exacta.`);
    return;
  }
  for (const [name, spec] of Object.entries(map)) {
    if (typeof spec !== "string" || !EXACT_SEMVER.test(spec)) {
      errors.push(
        `${file} (${label}): "${name}" usa "${String(spec)}" en vez de una versión exacta.`,
      );
    }
  }
}

/**
 * Lector de la parte de YAML que usa pnpm-workspace.yaml: mapas por sangría, listas con guion,
 * claves y valores con o sin comillas, comentarios. Lo que no entiende (llaves o corchetes en línea,
 * anclas, bloques `|` o `>`, tabuladores, valores en varias líneas, claves repetidas) lo rechaza
 * con un error: nunca lo deja pasar sin mirar. Devuelve `{ value, errors }`.
 */
export function parseWorkspaceYaml(text) {
  const errors = [];
  const lines = [];
  text.split(/\r?\n/).forEach((raw, idx) => {
    const n = idx + 1;
    if (raw.trim() === "" || raw.trim().startsWith("#")) return;
    if (/^ *\t/.test(raw)) {
      errors.push(`línea ${n}: tabulador en la sangría`);
      return;
    }
    const indent = raw.length - raw.trimStart().length;
    lines.push({ n, indent, text: raw.trim() });
  });

  /** Lee un escalar (con o sin comillas) y devuelve el texto o `undefined` si no lo entiende. */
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
          errors.push(`línea ${n}: escape no soportado en un texto con comillas`);
          return undefined;
        }
        if (first === '"' && c === '"') break;
        out += c;
      }
      if (i >= rest.length) {
        errors.push(`línea ${n}: comillas sin cerrar`);
        return undefined;
      }
      const tail = rest.slice(i + 1);
      if (tail.trim() !== "" && !/^\s+#/.test(tail)) {
        errors.push(`línea ${n}: texto después de las comillas`);
        return undefined;
      }
      return out;
    }
    if (/^[[{|>&*!%@`]/.test(rest) || rest === "-" || /^-\s/.test(rest) || /^\?\s/.test(rest)) {
      errors.push(`línea ${n}: forma de YAML no soportada ("${rest.slice(0, 20)}")`);
      return undefined;
    }
    const plain = rest.replace(/\s+#.*$/, "").trimEnd();
    if (/:(\s|$)/.test(plain)) {
      errors.push(`línea ${n}: dos claves en una línea o ":" suelto`);
      return undefined;
    }
    return plain;
  }

  /** Separa `clave: resto`. La clave puede llevar comillas. */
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
          errors.push(`línea ${n}: escape no soportado en una clave`);
          return undefined;
        }
        out += t[i];
      }
      if (i >= t.length) {
        errors.push(`línea ${n}: comillas sin cerrar en la clave`);
        return undefined;
      }
      key = out;
      after = t.slice(i + 1);
      if (!/^\s*:(\s|$)/.test(after)) {
        errors.push(`línea ${n}: se esperaba ":" después de la clave`);
        return undefined;
      }
      after = after.replace(/^\s*:/, "").trim();
    } else {
      const m = t.match(/^(.*?):(\s+(.*)|)$/);
      if (!m || m[1] === "") {
        errors.push(`línea ${n}: no es una clave "nombre: valor" ("${t.slice(0, 30)}")`);
        return undefined;
      }
      key = m[1].trim();
      if (/^[[{&*!?|>%@`]/.test(key)) {
        errors.push(`línea ${n}: clave con forma de YAML no soportada ("${key}")`);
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
        errors.push(`línea ${line.n}: elemento de lista vacío o anidado, no soportado`);
        continue;
      }
      const v = scalar(rest, line.n);
      if (v !== undefined) out.push(v);
      if (pos < lines.length && lines[pos].indent > indent) {
        errors.push(`línea ${lines[pos].n}: valor en varias líneas, no soportado`);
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
        errors.push(`línea ${line.n}: lista dentro de un mapa sin clave`);
        pos += 1;
        continue;
      }
      pos += 1;
      const kv = splitKey(line.text, line.n);
      if (!kv) continue;
      if (kv.key in out) errors.push(`línea ${line.n}: clave repetida "${kv.key}"`);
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
          errors.push(`línea ${lines[pos].n}: valor en varias líneas, no soportado`);
          pos += 1;
        }
      }
      out[kv.key] = value;
    }
    if (pos < lines.length && lines[pos].indent > indent) {
      errors.push(`línea ${lines[pos].n}: sangría que no corresponde`);
      pos += 1;
    }
    return out;
  }

  let value = null;
  if (lines.length > 0) {
    value = block(lines[0].indent);
    while (pos < lines.length) {
      errors.push(`línea ${lines[pos].n}: no se pudo leer`);
      pos += 1;
    }
  }
  return { value, errors };
}

/**
 * Los parches de dependencias (`pnpm patch`, ADR 0218): cada uno es de una versión exacta de un
 * paquete (un parche para un rango cambiaría código que nadie revisó) y está en `patches/`, en el
 * repositorio, donde se revisa como el resto del código.
 */
function checkPatchedDependencies(root, file, map, errors) {
  if (map === null || typeof map !== "object" || Array.isArray(map)) {
    errors.push(`${file} (patchedDependencies): se esperaba un mapa de paquete@versión a parche.`);
    return;
  }
  for (const [target, patch] of Object.entries(map)) {
    const at = target.lastIndexOf("@");
    const version = at > 0 ? target.slice(at + 1) : "";
    if (!EXACT_SEMVER.test(version)) {
      errors.push(
        `${file} (patchedDependencies): "${target}" no dice una versión exacta del paquete.`,
      );
    }
    if (
      typeof patch !== "string" ||
      !/^patches\/[^/]+\.patch$/.test(patch) ||
      !existsSync(join(root, patch))
    ) {
      errors.push(
        `${file} (patchedDependencies): el parche de "${target}" (${String(patch)}) no es un archivo de patches/.`,
      );
    }
  }
}

/**
 * Ajustes de pnpm que dejan terminar la instalación con un parche sin aplicar: uno de otra versión
 * (`allowUnusedPatches`) o uno que no calza (`ignorePatchFailures`, y su nombre viejo
 * `allowNonAppliedPatches`) quedan como aviso y la librería queda sin parche.
 */
const PATCH_ESCAPES = new Set([
  "allowUnusedPatches",
  "ignorePatchFailures",
  "allowNonAppliedPatches",
]);

/**
 * Revisa un campo de la configuración de pnpm (`pnpm-workspace.yaml` o el campo `pnpm` del
 * `package.json` raíz, que pnpm 10 lee los dos): versiones exactas, parches atados a una versión y
 * nada que deje caer un parche. Un campo que el control no conoce falla: no pasa sin revisar.
 */
function checkPnpmSetting(root, name, key, val, errors) {
  if (WORKSPACE_PLAIN_KEYS.has(key)) return;
  if (key === "overrides" || key === "catalog") {
    checkExactMap(name, key, val ?? {}, errors);
  } else if (key === "patchedDependencies") {
    checkPatchedDependencies(root, name, val, errors);
  } else if (PATCH_ESCAPES.has(key)) {
    errors.push(
      `${name}: "${key}" deja terminar la instalación con un parche sin aplicar y la dependencia queda sin parche; no se usa (ADR 0218).`,
    );
  } else if (key === "catalogs") {
    if (val === null || typeof val !== "object" || Array.isArray(val)) {
      errors.push(`${name} (catalogs): se esperaba un mapa de catálogos.`);
      return;
    }
    for (const [cat, entries] of Object.entries(val)) {
      checkExactMap(name, `catalogs.${cat}`, entries ?? {}, errors);
    }
  } else {
    errors.push(
      `${name}: el campo "${key}" no está revisado por check:supply; revísalo y agrégalo al control antes de usarlo.`,
    );
  }
}

/**
 * Revisa pnpm-workspace.yaml, donde pnpm 10 lee `overrides`, los catálogos y los parches: toda
 * versión que fije debe ser exacta, y un campo que el control no conoce falla (no pasa sin revisar).
 */
export function checkWorkspaceFile(root, errors) {
  const file = join(root, "pnpm-workspace.yaml");
  if (!existsSync(file)) return;
  const name = "pnpm-workspace.yaml";
  const { value, errors: parseErrors } = parseWorkspaceYaml(readFileSync(file, "utf8"));
  for (const e of parseErrors) {
    errors.push(
      `${name}: no se pudo leer con seguridad (${e}). Se rechaza en vez de dejarlo pasar.`,
    );
  }
  if (parseErrors.length > 0) return;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    errors.push(`${name}: se esperaba un mapa en la raíz.`);
    return;
  }
  for (const [key, val] of Object.entries(value)) {
    checkPnpmSetting(root, name, key, val, errors);
  }
}

/** Comprueba que todas las dependencias externas de los `package.json` usen versiones exactas. */
export function checkPinnedVersions(root) {
  const errors = [];
  const files = discoverPackageJsonFiles(root);
  let checkedDeps = 0;

  if (!existsSync(join(root, "pnpm-lock.yaml"))) {
    errors.push("Falta pnpm-lock.yaml en la raíz del repositorio.");
  }

  const npmrcPath = join(root, ".npmrc");
  if (!existsSync(npmrcPath)) {
    errors.push("Falta .npmrc en la raíz del repositorio (se requiere save-exact=true).");
  } else {
    const npmrc = readFileSync(npmrcPath, "utf8");
    if (!/^\s*save-exact\s*=\s*true\s*$/m.test(npmrc)) {
      errors.push(".npmrc debe declarar save-exact=true para fijar versiones nuevas.");
    }
  }

  for (const file of files) {
    const rel = relative(root, file) || "package.json";
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      errors.push(`${rel}: JSON inválido (${err instanceof Error ? err.message : String(err)})`);
      continue;
    }

    if (rel === "package.json") {
      if (
        typeof pkg.packageManager !== "string" ||
        !EXACT_PACKAGE_MANAGER.test(pkg.packageManager)
      ) {
        errors.push(
          `${rel}: "packageManager" debe fijar una versión exacta de pnpm (recibido: ${String(pkg.packageManager)}).`,
        );
      }
    }

    for (const block of DEP_BLOCKS) {
      const deps = pkg[block];
      if (!deps || typeof deps !== "object") continue;
      for (const [name, spec] of Object.entries(deps)) {
        if (typeof spec !== "string") {
          errors.push(`${rel} (${block}): "${name}" tiene una versión inválida.`);
          continue;
        }
        if (spec.startsWith("workspace:")) {
          if (!name.startsWith("@mixto/")) {
            errors.push(
              `${rel} (${block}): "${name}" usa "${spec}" pero no es un paquete interno.`,
            );
          }
          continue;
        }
        checkedDeps += 1;
        if (!EXACT_SEMVER.test(spec)) {
          errors.push(
            `${rel} (${block}): "${name}" usa "${spec}" en vez de una versión exacta (sin ^, ~, * ni rangos).`,
          );
        }
      }
    }

    // pnpm 10 lee su configuración también del campo `pnpm` del package.json raíz: ahí van las
    // mismas reglas que en pnpm-workspace.yaml (un parche sin versión o un ajuste que deja caer un
    // parche pasaría por aquí sin aviso).
    if (rel === "package.json" && pkg.pnpm !== undefined) {
      if (pkg.pnpm === null || typeof pkg.pnpm !== "object" || Array.isArray(pkg.pnpm)) {
        errors.push(`${rel} (pnpm): se esperaba un mapa.`);
      } else {
        for (const [key, val] of Object.entries(pkg.pnpm)) {
          // `overrides` se mira abajo, con los otros dos sitios de donde pnpm los lee.
          if (key !== "overrides") checkPnpmSetting(root, `${rel} (pnpm)`, key, val, errors);
        }
      }
    }

    // pnpm lee los `override` de tres sitios del package.json; se miran todos, no el primero.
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
 * Interpreta la salida cruda de `pnpm audit --json`.
 * Falla cerrado si el comando no devolvió una respuesta válida del registro (por ejemplo sin red).
 */
export function parseAuditOutput({ stdout, stderr = "", exitCode = 0, spawnError = null }) {
  if (spawnError) {
    return {
      ok: false,
      unavailable: true,
      message: `No se pudo ejecutar pnpm audit (${spawnError.message}). Esto NO significa que no haya fallas.`,
      advisories: [],
    };
  }
  const text = String(stdout ?? "").trim();
  if (!text) {
    const detail = String(stderr ?? "").trim();
    return {
      ok: false,
      unavailable: true,
      message: `No se pudo consultar la base de fallas conocidas (salida vacía${detail ? `: ${detail}` : ""}). Sin red no se puede dar el control por bueno.`,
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
      message: `No se pudo consultar la base de fallas conocidas (respuesta no JSON del registro: ${snippet}). Sin red o ante un error del registro, esto NO significa que no haya fallas.`,
      advisories: [],
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      unavailable: true,
      message:
        "La respuesta de pnpm audit no tiene el formato esperado. Esto NO significa que no haya fallas.",
      advisories: [],
    };
  }

  if (parsed.error) {
    const code = parsed.error.code ? `${parsed.error.code}: ` : "";
    const msg = parsed.error.message ?? JSON.stringify(parsed.error);
    return {
      ok: false,
      unavailable: true,
      message: `No se pudo consultar la base de fallas conocidas por falta de red o falla del registro (${code}${msg}). Esto NO significa que no haya fallas.`,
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
        "La respuesta de pnpm audit no trae el bloque de fallas ni metadatos. Esto NO significa que no haya fallas.",
      advisories: [],
    };
  }

  const advisories = Object.values(parsed.advisories);
  if (exitCode !== 0 && advisories.length === 0) {
    const detail = String(stderr ?? "").trim();
    return {
      ok: false,
      unavailable: true,
      message: `pnpm audit terminó con código ${exitCode} sin entregar fallas${detail ? ` (${detail})` : ""}. Esto NO significa que no haya fallas.`,
      advisories: [],
    };
  }

  return { ok: true, unavailable: false, message: null, advisories, metadata: parsed.metadata };
}

/** Comprueba si una excepción de falla coincide con un aviso concreto de `pnpm audit`. */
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

/** Evalúa las fallas conocidas frente al umbral de política y las excepciones vigentes. */
export function evaluateAdvisories(advisories, exceptions, today) {
  const failures = [];
  const warnings = [];
  const excepted = [];
  const expiredExceptions = [];

  for (const exc of exceptions.advisories) {
    if (today > exc.expires) {
      expiredExceptions.push(
        `Excepción de falla vencida: ${exc.id} en "${exc.package}" venció el ${exc.expires} (hoy es ${today}). Razón registrada: ${exc.reason}`,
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
    const title = adv.title ?? "Falla sin título";
    const where = `${pkg}${versions ? `@${versions}` : ""}`;
    const pathNote = paths.length > 0 ? ` [${paths.join("; ")}]` : "";

    const isBlocking = !KNOWN_SEVERITIES.has(severity) || BLOCKING_SEVERITIES.has(severity);
    if (!isBlocking) {
      const sla = REMEDIATION_SLA[severity] ?? "según política";
      warnings.push(`Aviso (${severity}, plazo ${sla}): ${id} en ${where} — ${title}${pathNote}`);
      continue;
    }

    const matching = exceptions.advisories.filter((exc) => matchesAdvisoryException(adv, exc));
    // An unknown severity is treated as the strictest.
    const maxDays = MAX_EXCEPTION_DAYS[severity] ?? MAX_EXCEPTION_DAYS.critical;
    const current = matching.filter((exc) => today <= exc.expires);
    const active = current.find((exc) => daysUntil(today, exc.expires) <= maxDays);
    if (!active && current[0]) {
      failures.push(
        `Falla ${severity} con una excepción más larga de lo permitido (${maxDays} días; vence el ${current[0].expires}, hoy es ${today}): ${id} en ${where} — ${title}${pathNote}`,
      );
      continue;
    }
    if (active) {
      excepted.push(
        `Excepción vigente hasta ${active.expires}: ${id} (${severity}) en ${where} — ${active.reason}`,
      );
      continue;
    }

    const expired = matching.find((exc) => today > exc.expires);
    if (expired) {
      failures.push(
        `Falla ${severity} con excepción vencida (${expired.expires}): ${id} en ${where} — ${title}${pathNote}`,
      );
      continue;
    }

    const sla = REMEDIATION_SLA[severity] ?? "inmediata";
    failures.push(
      `Falla ${severity} sobre el umbral (plazo ${sla}): ${id} en ${where} — ${title}${pathNote}`,
    );
  }

  return {
    failures: [...expiredExceptions, ...failures],
    warnings,
    excepted,
  };
}

/** Interpreta la salida de `pnpm licenses list --json`. */
export function parseLicensesOutput({ stdout, stderr = "", exitCode = 0, spawnError = null }) {
  if (spawnError) {
    return {
      ok: false,
      message: `No se pudo ejecutar pnpm licenses list (${spawnError.message}).`,
      packages: [],
    };
  }
  const text = String(stdout ?? "").trim();
  if (exitCode !== 0 || !text) {
    const detail = String(stderr ?? "").trim() || text;
    return {
      ok: false,
      message: `No se pudieron leer las licencias instaladas (código ${exitCode}${detail ? `: ${detail}` : ""}). Corre pnpm install --frozen-lockfile primero.`,
      packages: [],
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      message: "La salida de pnpm licenses list no es JSON válido.",
      packages: [],
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      message: "La salida de pnpm licenses list no tiene el formato esperado.",
      packages: [],
    };
  }

  const packages = [];
  for (const [groupLicense, entries] of Object.entries(parsed)) {
    if (!Array.isArray(entries)) {
      return {
        ok: false,
        message: `Formato inválido en licencias para "${groupLicense}".`,
        packages: [],
      };
    }
    for (const entry of entries) {
      if (!entry || typeof entry !== "object" || typeof entry.name !== "string") {
        return {
          ok: false,
          message: `Entrada inválida de paquete bajo licencia "${groupLicense}".`,
          packages: [],
        };
      }
      const versions =
        Array.isArray(entry.versions) && entry.versions.length > 0
          ? entry.versions.map(String)
          : ["(sin versión)"];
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
        "No se encontraron dependencias instaladas al revisar licencias. Corre pnpm install --frozen-lockfile primero.",
      packages: [],
    };
  }

  return { ok: true, message: null, packages };
}

/** Evalúa las licencias de cada paquete frente a la lista permitida y las excepciones. */
export function evaluateLicenses(packages, exceptions, today) {
  const failures = [];
  const excepted = [];
  const expiredExceptions = [];

  for (const exc of exceptions.licenses) {
    if (exc.expires !== undefined && today > exc.expires) {
      expiredExceptions.push(
        `Excepción de licencia vencida: "${exc.package}" (${exc.license}) venció el ${exc.expires} (hoy es ${today}). Razón registrada: ${exc.reason}`,
      );
    }
  }

  for (const pkg of packages) {
    const versionList = pkg.versions.join(", ");
    if (pkg.license !== pkg.groupLicense) {
      failures.push(
        `Licencia inconsistente en ${pkg.name}@${versionList}: grupo "${pkg.groupLicense}" vs paquete "${pkg.license}".`,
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
      const until = active.expires ? ` (vigente hasta ${active.expires})` : "";
      excepted.push(
        `Excepción de licencia${until}: ${pkg.name}@${versionList} [${pkg.license}] — ${active.reason}`,
      );
      continue;
    }

    const expired = matching.find((exc) => exc.expires !== undefined && today > exc.expires);
    if (expired) {
      failures.push(
        `Licencia no permitida con excepción vencida (${expired.expires}): ${pkg.name}@${versionList} tiene "${pkg.license || "(vacía)"}".`,
      );
      continue;
    }

    failures.push(
      `Licencia no permitida o desconocida: ${pkg.name}@${versionList} tiene "${pkg.license || "(vacía)"}".`,
    );
  }

  return {
    failures: [...expiredExceptions, ...failures],
    excepted,
  };
}

/** Ejecuta el control completo con datos reales o inyectados (para pruebas sin red). */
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
      errors: [`Fecha de evaluación inválida: "${today}" (usa YYYY-MM-DD).`],
      warnings: [],
      excepted: [],
      summary: null,
    };
  }

  const errors = [];
  const warnings = [];
  const excepted = [];

  // 1. Versiones fijadas
  const pinned = checkPinnedVersions(root);
  errors.push(...pinned.errors);

  // 2. Excepciones
  let exceptions = null;
  if (!existsSync(exceptionsPath)) {
    errors.push(
      `Falta el archivo de excepciones: ${relative(root, exceptionsPath) || exceptionsPath}`,
    );
  } else {
    try {
      const raw = JSON.parse(readFileSync(exceptionsPath, "utf8"));
      const validated = validateExceptions(raw);
      if (!validated.ok) errors.push(...validated.errors);
      else exceptions = validated.data;
    } catch (err) {
      errors.push(
        `No se pudo leer el archivo de excepciones (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
  }

  // 3. Fallas conocidas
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

  // 4. Licencias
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
      if (!value) throw new Error(`Falta el valor de ${arg}`);
      opts[arg.slice(2)] = value;
      i += 1;
    } else {
      throw new Error(`Opción no reconocida: ${arg}`);
    }
  }
  return opts;
}

if (llamadoDirecto(import.meta.url)) {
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
      console.error(`--audit-exit-code debe ser un entero (recibido: ${opts["audit-exit-code"]})`);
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
      `Avisos de cadena de dependencias:\n${result.warnings.map((w) => `  - ${w}`).join("\n")}`,
    );
  }
  if (result.excepted.length > 0) {
    console.log(`Excepciones aplicadas:\n${result.excepted.map((e) => `  - ${e}`).join("\n")}`);
  }
  if (!result.ok) {
    console.error(
      `Control de cadena de dependencias falló:\n${result.errors.map((e) => `  - ${e}`).join("\n")}`,
    );
    process.exit(1);
  }
  const advWord = result.summary.advisoriesCount === 1 ? "aviso" : "avisos";
  console.log(
    `Cadena de dependencias en verde: ${result.summary.pinnedDependencies} dependencias fijadas en ${result.summary.packageFiles} manifiestos, ${result.summary.licensedPackagesCount} paquetes revisados por licencia, ${result.summary.advisoriesCount} ${advWord} en auditoría (umbral: high/critical).`,
  );
}

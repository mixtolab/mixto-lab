// Regla de agnosticismo. Falla si:
//   1. Cualquier archivo del repo, o su ruta, contiene una palabra prohibida (nombres de
//      clientes o productos ajenos, como hash). La lista propia de quien mantiene una copia
//      no viaja en el repo: entra por MIXTO_BLOCKED_HASHES o scripts/agnostic.local.json
//      (ADR 0216).
//   2. El código del producto (productDirs) nombra una plataforma, en su texto o en su ruta.
//      Salvo en `platformAllowedDirs` y, para un conector (`packages/connector-*`), las
//      plataformas que él mismo declara en su `package.json` (`"mixto": { "platforms": [...] }`):
//      así sumar un conector no obliga a tocar este archivo (ADR 0044).
//   3. El código del producto, fuera de las pruebas, fija una zona horaria, una moneda o un
//      país para escribir números y fechas (ADR 0229).
//   4. Un archivo escribe el nombre del producto a medias (`productName`, ADR 0230).
// Sin lista propia avisa siempre; con MIXTO_REQUIRE_BLOCKED_HASHES=true además falla (ADR 0260).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

// El archivo de versiones exactas lista paquetes de terceros: no es texto del producto.
const SKIP_FILES = new Set(["pnpm-lock.yaml"]);
const TEST = /\.(test|spec)\.(c|m)?(t|j)sx?$/;
const CODE = /\.(c|m)?(t|j)sx?$/;
const SQL = /\.sql$/;
// Una zona horaria IANA escrita como texto: "America/Santiago", 'Europe/Madrid'.
const TIMEZONE =
  /["'`](?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Z][A-Za-z_]+(?:\/[A-Z][A-Za-z_]+)?["'`]/;
// Una moneda ISO 4217 escrita como texto junto a la palabra "currency": como propiedad
// (currency: "EUR", "currency": "EUR"), como asignación (currency = "EUR") o como valor por
// defecto de una columna en SQL.
const CURRENCY = /(?:currency|CURRENCY)["'`]?\s*[:=]\s*["'`][A-Z]{3}["'`]/;
const SQL_CURRENCY = /currency[^;\n]*\bdefault\s+'[A-Za-z]{3}'/i;
// Un idioma con país escrito como texto: "es-CL", 'en-US'. Con eso, los números y las fechas se
// escribirían como en un país que nadie eligió.
const REGION_LOCALE = /["'][a-z]{2,3}-(?:[A-Z]{2}|\d{3})["']/;
// Lo que solo corre en pruebas: los recorridos y su configuración sí dicen de qué país es su
// navegador inventado.
const TEST_SUPPORT = /\/(e2e|testing)\/|\.config\.(c|m)?(t|j)s$/;

export const sha256 = (word) => createHash("sha256").update(word).digest("hex");

/** Parte un texto en palabras: separa por símbolos y por cambios de minúscula a mayúscula. */
export function words(text) {
  const out = new Set();
  for (const chunk of text.split(/[^A-Za-z0-9]+/)) {
    if (!chunk) continue;
    out.add(chunk.toLowerCase());
    for (const part of chunk.split(/(?<=[a-z0-9])(?=[A-Z])/)) out.add(part.toLowerCase());
  }
  return out;
}

const HASH = /^[0-9a-f]{64}$/;
export const LOCAL_LIST = "agnostic.local.json";

/**
 * Las huellas prohibidas que no viajan en el repo: las de `MIXTO_BLOCKED_HASHES` (separadas por
 * comas o espacios) y las de `agnostic.local.json` junto a este guion (`{ "blockedHashes": [] }`).
 * Una lista mal escrita es un error: ignorarla dejaría de vigilar sin avisar.
 */
export function readPrivateHashes(dir, env) {
  const fromEnv = (env.MIXTO_BLOCKED_HASHES ?? "").split(/[\s,]+/).filter(Boolean);
  const file = join(dir, LOCAL_LIST);
  const fromFile = existsSync(file) ? JSON.parse(readFileSync(file, "utf8"))?.blockedHashes : [];
  if (!Array.isArray(fromFile)) throw new Error(`${LOCAL_LIST}: falta la lista "blockedHashes"`);
  const hashes = [...fromEnv, ...fromFile];
  // El valor no se repite en el mensaje: podría ser la palabra, escrita en vez de su huella.
  if (hashes.some((h) => typeof h !== "string" || !HASH.test(h))) {
    throw new Error(`Cada palabra prohibida va como su huella: check-agnostic.mjs --hash palabra`);
  }
  return [...new Set(hashes)];
}

/**
 * Qué decir cuando no hay lista propia, contando solo la que no viaja en el repo: sin ella no se
 * vigila ningún nombre de cliente ni de producto ajeno. `falla` lo pide quien sí debería tenerla
 * (en CI, un push a main de un repo que no es fork).
 */
export function missingPrivateList(privateHashes, env) {
  if (privateHashes.length > 0) return null;
  const falla = env.MIXTO_REQUIRE_BLOCKED_HASHES === "true";
  const mensaje =
    "Sin lista privada de palabras prohibidas: no se vigila ningún nombre de cliente ni de " +
    "producto ajeno. Va en MIXTO_BLOCKED_HASHES (en GitHub, un secreto del repo) o en " +
    `scripts/${LOCAL_LIST} (ADR 0216).`;
  return { falla, mensaje };
}

/**
 * Las veces que un texto escribe el nombre corto sin el resto. Entre las dos partes puede haber un
 * salto de línea y la marca con que sigue un comentario o una cita.
 */
export function shortNames(text, { short, rest }) {
  const found = new RegExp(`\\b${short}\\b(?!(?:\\s|\\*|#|//|>)+${rest}\\b)`, "g");
  return [...text.matchAll(found)].map((m) => text.slice(0, m.index).split("\n").length);
}

/** Las plataformas que declara el conector dueño de esta ruta (carpeta más `/`), si lo hay. */
function declaredPlatformsFor(normalizedPath, connectorPlatforms) {
  for (const [dir, names] of Object.entries(connectorPlatforms)) {
    if (normalizedPath.startsWith(`${dir}/`)) return new Set(names);
  }
  return new Set();
}

/**
 * Lee la declaración de cada conector: `{ "packages/connector-x": ["googleapis"] }`. Una
 * declaración mal escrita se informa como problema en vez de ignorarse.
 */
export function readConnectorPlatforms(root) {
  const map = {};
  const problems = [];
  const packages = join(root, "packages");
  if (!existsSync(packages)) return { map, problems };
  for (const name of readdirSync(packages)) {
    if (!name.startsWith("connector-")) continue;
    const file = join(packages, name, "package.json");
    if (!existsSync(file)) continue;
    const declared = JSON.parse(readFileSync(file, "utf8"))?.mixto?.platforms;
    if (declared === undefined) continue;
    const ok = Array.isArray(declared) && declared.every((n) => typeof n === "string");
    if (!ok) {
      problems.push(
        `packages/${name}/package.json: "mixto.platforms" debe ser una lista de textos`,
      );
      continue;
    }
    map[`packages/${name}`] = declared;
  }
  return { map, problems };
}

/**
 * Revisa un archivo y devuelve la lista de problemas encontrados. La ruta cuenta como texto:
 * un archivo que se llama como una plataforma o como una palabra prohibida también falla.
 */
export function checkFile(path, text, config) {
  const problems = [];
  const blocked = new Set(config.blockedHashes);
  const normalized = path.split(sep).join("/");
  const all = `${normalized}\n${text}`;
  const tokens = words(all);
  for (const word of tokens) {
    if (blocked.has(sha256(word))) problems.push(`${normalized}: contiene una palabra prohibida`);
  }
  const inProduct = config.productDirs.some((d) => normalized.startsWith(`${d}/`));
  const platformAllowed = config.platformAllowedDirs.some((d) => normalized.startsWith(`${d}/`));
  const declared = declaredPlatformsFor(normalized, config.connectorPlatforms ?? {});
  if (inProduct && !platformAllowed) {
    const lower = all.toLowerCase();
    for (const name of config.platforms) {
      if (declared.has(name)) continue;
      // Un nombre con símbolos ("fly.io") no es una sola palabra: se busca tal cual.
      const found = /^[a-z0-9]+$/.test(name) ? tokens.has(name) : lower.includes(name);
      if (found) problems.push(`${normalized}: nombra la plataforma "${name}"`);
    }
  }
  if (inProduct && !TEST.test(normalized)) {
    const code = CODE.test(normalized);
    const sql = SQL.test(normalized);
    if ((code || sql) && TIMEZONE.test(text)) {
      problems.push(`${normalized}: fija una zona horaria`);
    }
    if ((code && CURRENCY.test(text)) || (sql && SQL_CURRENCY.test(text))) {
      problems.push(`${normalized}: fija una moneda`);
    }
    if (code && !TEST_SUPPORT.test(normalized) && REGION_LOCALE.test(text)) {
      problems.push(`${normalized}: fija el país de números y fechas`);
    }
  }
  const name = config.productName;
  if (name && !name.allowedIn.some((p) => normalized === p || normalized.startsWith(p))) {
    for (const line of shortNames(text, name)) {
      problems.push(`${normalized}:${line}: el nombre es "${name.short} ${name.rest}", completo`);
    }
  }
  return [...new Set(problems)];
}

/**
 * Archivos a revisar: los que git sigue y los nuevos que no están ignorados. Así entra
 * cualquier tipo de archivo, y lo ignorado (dependencias, builds, .env) queda fuera.
 */
export function listFiles(root) {
  const out = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  return out
    .split("\0")
    .filter(
      (f) => f !== "" && !SKIP_FILES.has(f.split("/").pop() ?? "") && existsSync(join(root, f)),
    );
}

export function checkRepo(root, config) {
  const files = listFiles(root);
  const connectors = readConnectorPlatforms(root);
  const full = { ...config, connectorPlatforms: connectors.map };
  const problems = files.flatMap((f) => {
    const bytes = readFileSync(join(root, f));
    // De un archivo binario (imagen, fuente) solo se revisa la ruta.
    const text = bytes.includes(0) ? "" : bytes.toString("utf8");
    return checkFile(f, text, full);
  });
  return { files: files.length, problems: [...connectors.problems, ...problems] };
}

if (llamadoDirecto(import.meta.url)) {
  const here = fileURLToPath(new URL(".", import.meta.url));
  if (process.argv[2] === "--hash") {
    console.log(sha256(String(process.argv[3] ?? "").toLowerCase()));
    process.exit(0);
  }
  const config = JSON.parse(readFileSync(join(here, "agnostic.config.json"), "utf8"));
  const privateHashes = readPrivateHashes(here, process.env);
  const blockedHashes = [...new Set([...config.blockedHashes, ...privateHashes])];
  const { files, problems } = checkRepo(join(here, ".."), { ...config, blockedHashes });
  const sinLista = missingPrivateList(privateHashes, process.env);
  if (sinLista) {
    // En GitHub Actions la anotación se ve en la página del control y del PR.
    if (process.env.GITHUB_ACTIONS === "true") {
      console.log(`::${sinLista.falla ? "error" : "warning"}::${sinLista.mensaje}`);
    } else {
      console.error(`Aviso: ${sinLista.mensaje}`);
    }
  }
  if (problems.length > 0) {
    console.error(`Regla de agnosticismo rota:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
  if (problems.length > 0 || sinLista?.falla) process.exit(1);
  console.log(
    `Regla de agnosticismo: ${files} archivos revisados, ${blockedHashes.length} palabras prohibidas vigiladas, sin problemas.`,
  );
}

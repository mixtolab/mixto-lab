// Agnosticism rule. It fails if:
//   1. Any file of the repo, or its path, contains a forbidden word (names of other people's
//      clients or products, as a hash). The list of whoever keeps a copy of their own
//      does not travel in the repo: it comes in through MIXTO_BLOCKED_HASHES or scripts/agnostic.local.json
//      (ADR 0216).
//   2. The product's code (productDirs) names a platform, in its text or in its path.
//      Except in `platformAllowedDirs` and, for a connector (`packages/connector-*`), the
//      platforms it declares itself in its `package.json` (`"mixto": { "platforms": [...] }`):
//      that way adding a connector does not force touching this file (ADR 0044).
//   3. The product's code, outside tests, fixes a time zone, a currency or a
//      country for writing numbers and dates (ADR 0229).
//   4. A file writes the product's name half way (`productName`, ADR 0230).
// Without a list of its own it always warns; with MIXTO_REQUIRE_BLOCKED_HASHES=true it also fails (ADR 0260).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

// The file of exact versions lists third-party packages: it is not text of the product.
const SKIP_FILES = new Set(["pnpm-lock.yaml"]);
const TEST = /\.(test|spec)\.(c|m)?(t|j)sx?$/;
const CODE = /\.(c|m)?(t|j)sx?$/;
const SQL = /\.sql$/;
// An IANA time zone written as text: "America/Santiago", 'Europe/Madrid'.
const TIMEZONE =
  /["'`](?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Z][A-Za-z_]+(?:\/[A-Z][A-Za-z_]+)?["'`]/;
// An ISO 4217 currency written as text next to the word "currency": as a property
// (currency: "EUR", "currency": "EUR"), as an assignment (currency = "EUR") or as the default
// value of a column in SQL.
const CURRENCY = /(?:currency|CURRENCY)["'`]?\s*[:=]\s*["'`][A-Z]{3}["'`]/;
const SQL_CURRENCY = /currency[^;\n]*\bdefault\s+'[A-Za-z]{3}'/i;
// A language with a country written as text: "es-CL", 'en-US'. With that, numbers and dates would be
// written as in a country nobody chose.
const REGION_LOCALE = /["'][a-z]{2,3}-(?:[A-Z]{2}|\d{3})["']/;
// What only runs in tests: the walks and their configuration do say which country their
// made-up browser is from.
const TEST_SUPPORT = /\/(e2e|testing)\/|\.config\.(c|m)?(t|j)s$/;

export const sha256 = (word) => createHash("sha256").update(word).digest("hex");

/** Splits a text into words: it separates by symbols and by changes from lower case to upper case. */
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
 * The forbidden hashes that do not travel in the repo: those of `MIXTO_BLOCKED_HASHES` (separated by
 * commas or spaces) and those of `agnostic.local.json` next to this script (`{ "blockedHashes": [] }`).
 * A badly written list is an error: ignoring it would stop watching without warning.
 */
export function readPrivateHashes(dir, env) {
  const fromEnv = (env.MIXTO_BLOCKED_HASHES ?? "").split(/[\s,]+/).filter(Boolean);
  const file = join(dir, LOCAL_LIST);
  const fromFile = existsSync(file) ? JSON.parse(readFileSync(file, "utf8"))?.blockedHashes : [];
  if (!Array.isArray(fromFile))
    throw new Error(`${LOCAL_LIST}: the "blockedHashes" list is missing`);
  const hashes = [...fromEnv, ...fromFile];
  // The value is not repeated in the message: it could be the word, written instead of its hash.
  if (hashes.some((h) => typeof h !== "string" || !HASH.test(h))) {
    throw new Error(`Each forbidden word goes as its hash: check-agnostic.mjs --hash word`);
  }
  return [...new Set(hashes)];
}

/**
 * What to say when there is no list of one's own, counting only the one that does not travel in the repo:
 * without it no name of another's client or product is watched. `fail` is asked for by whoever should have it
 * (in CI, a push to main of a repo that is not a fork).
 */
export function missingPrivateList(privateHashes, env) {
  if (privateHashes.length > 0) return null;
  const fail = env.MIXTO_REQUIRE_BLOCKED_HASHES === "true";
  const message =
    "No private list of forbidden words: no name of another's client or " +
    "product is watched. It goes in MIXTO_BLOCKED_HASHES (on GitHub, a repo secret) or in " +
    `scripts/${LOCAL_LIST} (ADR 0216).`;
  return { fail, message };
}

/**
 * The times a text writes the short name without the rest. Between the two parts there may be a
 * line break and the mark with which a comment or a quote goes on.
 */
export function shortNames(text, { short, rest }) {
  const found = new RegExp(`\\b${short}\\b(?!(?:\\s|\\*|#|//|>)+${rest}\\b)`, "g");
  return [...text.matchAll(found)].map((m) => text.slice(0, m.index).split("\n").length);
}

/** The platforms declared by the connector that owns this path (folder plus `/`), if there is one. */
function declaredPlatformsFor(normalizedPath, connectorPlatforms) {
  for (const [dir, names] of Object.entries(connectorPlatforms)) {
    if (normalizedPath.startsWith(`${dir}/`)) return new Set(names);
  }
  return new Set();
}

/**
 * Reads each connector's declaration: `{ "packages/connector-x": ["googleapis"] }`. A
 * badly written declaration is reported as a problem instead of being ignored.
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
      problems.push(`packages/${name}/package.json: "mixto.platforms" must be a list of texts`);
      continue;
    }
    map[`packages/${name}`] = declared;
  }
  return { map, problems };
}

/**
 * Reviews a file and returns the list of problems found. The path counts as text:
 * a file named like a platform or like a forbidden word also fails.
 */
export function checkFile(path, text, config) {
  const problems = [];
  const blocked = new Set(config.blockedHashes);
  const normalized = path.split(sep).join("/");
  const all = `${normalized}\n${text}`;
  const tokens = words(all);
  for (const word of tokens) {
    if (blocked.has(sha256(word))) problems.push(`${normalized}: contains a forbidden word`);
  }
  const inProduct = config.productDirs.some((d) => normalized.startsWith(`${d}/`));
  const platformAllowed = config.platformAllowedDirs.some((d) => normalized.startsWith(`${d}/`));
  const declared = declaredPlatformsFor(normalized, config.connectorPlatforms ?? {});
  if (inProduct && !platformAllowed) {
    const lower = all.toLowerCase();
    for (const name of config.platforms) {
      if (declared.has(name)) continue;
      // A name with symbols ("fly.io") is not a single word: it is searched as is.
      const found = /^[a-z0-9]+$/.test(name) ? tokens.has(name) : lower.includes(name);
      if (found) problems.push(`${normalized}: names the platform "${name}"`);
    }
  }
  if (inProduct && !TEST.test(normalized)) {
    const code = CODE.test(normalized);
    const sql = SQL.test(normalized);
    if ((code || sql) && TIMEZONE.test(text)) {
      problems.push(`${normalized}: fixes a time zone`);
    }
    if ((code && CURRENCY.test(text)) || (sql && SQL_CURRENCY.test(text))) {
      problems.push(`${normalized}: fixes a currency`);
    }
    if (code && !TEST_SUPPORT.test(normalized) && REGION_LOCALE.test(text)) {
      problems.push(`${normalized}: fixes the country of numbers and dates`);
    }
  }
  const name = config.productName;
  if (name && !name.allowedIn.some((p) => normalized === p || normalized.startsWith(p))) {
    for (const line of shortNames(text, name)) {
      problems.push(`${normalized}:${line}: the name is "${name.short} ${name.rest}", in full`);
    }
  }
  return [...new Set(problems)];
}

/**
 * Files to review: those git tracks and the new ones that are not ignored. That way any
 * kind of file comes in, and what is ignored (dependencies, builds, .env) stays out.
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
    // Of a binary file (image, font) only the path is reviewed.
    const text = bytes.includes(0) ? "" : bytes.toString("utf8");
    return checkFile(f, text, full);
  });
  return { files: files.length, problems: [...connectors.problems, ...problems] };
}

if (calledDirectly(import.meta.url)) {
  const here = fileURLToPath(new URL(".", import.meta.url));
  if (process.argv[2] === "--hash") {
    console.log(sha256(String(process.argv[3] ?? "").toLowerCase()));
    process.exit(0);
  }
  const config = JSON.parse(readFileSync(join(here, "agnostic.config.json"), "utf8"));
  const privateHashes = readPrivateHashes(here, process.env);
  const blockedHashes = [...new Set([...config.blockedHashes, ...privateHashes])];
  const { files, problems } = checkRepo(join(here, ".."), { ...config, blockedHashes });
  const withoutList = missingPrivateList(privateHashes, process.env);
  if (withoutList) {
    // In GitHub Actions the annotation is seen on the page of the check and of the PR.
    if (process.env.GITHUB_ACTIONS === "true") {
      console.log(`::${withoutList.fail ? "error" : "warning"}::${withoutList.message}`);
    } else {
      console.error(`Notice: ${withoutList.message}`);
    }
  }
  if (problems.length > 0) {
    console.error(`Agnosticism rule broken:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
  if (problems.length > 0 || withoutList?.fail) process.exit(1);
  console.log(
    `Agnosticism rule: ${files} files reviewed, ${blockedHashes.length} forbidden words watched, no problems.`,
  );
}

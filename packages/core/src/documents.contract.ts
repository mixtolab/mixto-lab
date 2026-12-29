/**
 * Automatic rule of schema versions. `documents.contract.test.ts` uses it on the registered
 * documents, and `documents.contract-rule.test.ts` tests the rule itself with made-up documents. It
 * is not exported from the package index: it reads files.
 *
 * For each document it requires:
 * 1. Plain schemas: what the schema validates is exactly what its frozen copy says. Validations
 *    made with functions, those that rewrite the value, regular expressions with flags, default
 *    values and objects that discard unknown keys are left out. None of that shows in the frozen
 *    copy and it could change without notice.
 * 2. The schema of each version matches its frozen copy in `schemas/<type>.v<N>.json`. If someone
 *    changes a published version, it fails: a new version has to be added.
 * 3. Every version has at least one example in `fixtures/<type>/v<N>-<name>.json`.
 * 4. Each example of an earlier version has its counterpart in the next version, with the same
 *    name, and that counterpart is exactly what the conversion delivers. So the result of each
 *    conversion is written down and reviewed, and does not change afterwards.
 * 5. Each example opens in the current version and, saved again, is equal to the example of the
 *    current version.
 * 6. There are no leftover frozen copies or examples of versions or types that do not exist.
 *
 * With `update` it writes what is missing (frozen copies and example counterparts). It never
 * overwrites.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { type DocumentDefinition, SCHEMA_VERSION_KEY } from "./documents";

export interface ContractOptions {
  /** Folder of the frozen copies: `<type>.v<N>.json`. */
  schemasDir: string;
  /** Folder of the examples: `<type>/v<N>-<name>.json`. */
  fixturesDir: string;
  /** Writes the frozen copies and example counterparts that are missing. */
  update?: boolean;
}

type AnyDocument = DocumentDefinition<unknown>;

const FIXTURE_FILE = /^v([1-9]\d*)-([a-z0-9][a-z0-9-]*)\.json$/;
const SCHEMA_FILE = /^([a-z][a-z0-9-]*)\.v([1-9]\d*)\.json$/;

const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
const list = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The internal definition of a Zod node (schema or validation), if it is one. */
function zodDef(node: object): Record<string, unknown> | null {
  if (!("_zod" in node)) return null;
  const internals = node._zod;
  if (internals === null || typeof internals !== "object" || !("def" in internals)) return null;
  return isRecord(internals.def) ? internals.def : null;
}

// Schema types that make reading and saving not the same, or that hide an invalid value.
const NOT_PLAIN_TYPES = new Set(["transform", "pipe", "catch", "default", "prefault", "custom"]);

/** Problems that prevent a schema from being fully described by its frozen copy. */
export function plainSchemaProblems(schema: z.ZodType): string[] {
  const problems = new Set<string>();
  const seen = new Set<object>();
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (node instanceof RegExp) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const def = zodDef(node);
    if (!def) {
      for (const value of Object.values(node)) visit(value);
      return;
    }
    if (typeof def.type === "string" && NOT_PLAIN_TYPES.has(def.type)) {
      problems.add(`uses "${def.type}", which changes or hides the stored value`);
    }
    if (def.check === "custom") problems.add("uses a custom check (refine)");
    if (def.check === "overwrite") problems.add("rewrites the value (trim, toLowerCase, ...)");
    if (def.coerce === true) problems.add("coerces the value");
    if (def.format === "regex" && def.pattern instanceof RegExp && def.pattern.flags !== "") {
      problems.add(`uses a regular expression with flags (/${def.pattern.flags})`);
    }
    if (def.type === "lazy" && typeof def.getter === "function") visit(def.getter());
    for (const value of Object.values(def)) visit(value);
  };
  visit(schema);

  try {
    const read = z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" });
    const written = z.toJSONSchema(schema, { target: "draft-2020-12", io: "output" });
    if (!isDeepStrictEqual(read, written)) {
      problems.add("reads and writes different shapes: objects must be strict, without defaults");
    }
    if (isRecord(read.properties) && Object.hasOwn(read.properties, SCHEMA_VERSION_KEY)) {
      problems.add(`declares the reserved key "${SCHEMA_VERSION_KEY}"`);
    }
  } catch (error) {
    problems.add(`cannot be frozen: ${error instanceof Error ? error.message : String(error)}`);
  }
  return [...problems];
}

function frozenSchema(schema: z.ZodType): unknown {
  // Goes through text so that it ends up equal to what is read from the file.
  return JSON.parse(JSON.stringify(z.toJSONSchema(schema, { target: "draft-2020-12" })));
}

/** Checks a document against its frozen copies and examples. Returns the problems. */
export function checkDocumentContract(doc: AnyDocument, options: ContractOptions): string[] {
  const problems: string[] = [];
  const { kind, currentVersion } = doc;
  const versions = Object.keys(doc.versions)
    .map(Number)
    .sort((a, b) => a - b);

  // 1 and 2. Plain schemas, equal to their frozen copy.
  for (const version of versions) {
    const schema = doc.versions[version];
    if (!schema) continue;
    const label = `${kind} v${version}`;
    const notPlain = plainSchemaProblems(schema);
    for (const problem of notPlain) problems.push(`${label}: schema ${problem}`);
    if (notPlain.length > 0) continue;

    const path = join(options.schemasDir, `${kind}.v${version}.json`);
    if (!existsSync(path)) {
      if (!options.update) {
        problems.push(`${label}: has no frozen copy. Run UPDATE_SCHEMAS=1 to freeze it`);
        continue;
      }
      mkdirSync(options.schemasDir, { recursive: true });
      writeFileSync(path, pretty(frozenSchema(schema)));
    }
    if (!isDeepStrictEqual(readJson(path), frozenSchema(schema))) {
      problems.push(
        `${label}: schema changed after it was published. Published versions are frozen: ` +
          `restore it and add version ${currentVersion + 1} with an upgrade from ` +
          `${currentVersion} and its fixtures`,
      );
    }
  }

  // 6. No leftover frozen copies.
  for (const file of list(options.schemasDir)) {
    const match = SCHEMA_FILE.exec(file);
    if (match?.[1] !== kind) continue;
    if (!versions.includes(Number(match[2]))) {
      problems.push(`${kind}: ${file} is the frozen copy of a version that no longer exists`);
    }
  }

  // 3 to 6. Examples.
  const dir = join(options.fixturesDir, kind);
  const fixtures = new Map<number, Set<string>>();
  for (const file of list(dir)) {
    const match = FIXTURE_FILE.exec(file);
    const version = Number(match?.[1]);
    const name = match?.[2];
    if (!name || !versions.includes(version)) {
      problems.push(`${kind}: fixtures/${kind}/${file} is not v<N>-<name>.json of a known version`);
      continue;
    }
    fixtures.set(version, (fixtures.get(version) ?? new Set()).add(name));
  }

  const fixturePath = (version: number, name: string) => join(dir, `v${version}-${name}.json`);

  for (const version of versions) {
    const names = fixtures.get(version) ?? new Set<string>();
    if (names.size === 0) {
      problems.push(`${kind} v${version}: has no fixture in fixtures/${kind}/v${version}-*.json`);
    }
    for (const name of names) {
      const file = `fixtures/${kind}/v${version}-${name}.json`;
      const raw = readJson(fixturePath(version, name));
      if (!isRecord(raw) || raw[SCHEMA_VERSION_KEY] !== version) {
        problems.push(`${file}: must declare ${SCHEMA_VERSION_KEY} ${version}`);
        continue;
      }
      const { [SCHEMA_VERSION_KEY]: _version, ...body } = raw;
      const schema = doc.versions[version];
      const stored = schema?.safeParse(body);
      if (!stored?.success) {
        problems.push(`${file}: does not match version ${version}`);
        continue;
      }
      if (!isDeepStrictEqual(stored.data, body)) {
        problems.push(`${file}: is not kept as written by version ${version}`);
        continue;
      }

      if (version === currentVersion) {
        // 5. Opening and saving a current document leaves it the same.
        try {
          const saved = doc.serialize(doc.parse(raw).value);
          if (!isDeepStrictEqual(saved, raw)) {
            problems.push(`${file}: changes when it is opened and saved again`);
          }
        } catch (error) {
          problems.push(`${file}: cannot be opened: ${String(error)}`);
        }
        continue;
      }

      // 4. The counterpart in the next version is exactly what the conversion delivers.
      const next = version + 1;
      const nextFile = `fixtures/${kind}/v${next}-${name}.json`;
      let upgraded: unknown;
      try {
        upgraded = doc.versions[next]?.parse(doc.upgrades[version]?.(stored.data));
      } catch (error) {
        problems.push(`${file}: upgrade to version ${next} failed: ${String(error)}`);
        continue;
      }
      const expected = { [SCHEMA_VERSION_KEY]: next, ...(isRecord(upgraded) ? upgraded : {}) };
      if (!existsSync(fixturePath(next, name))) {
        if (!options.update) {
          problems.push(
            `${file}: has no pair ${nextFile} with the result of the upgrade. ` +
              "Run UPDATE_SCHEMAS=1 to write it, then review it",
          );
          continue;
        }
        writeFileSync(fixturePath(next, name), pretty(expected));
        fixtures.set(next, (fixtures.get(next) ?? new Set()).add(name));
      } else if (!isDeepStrictEqual(readJson(fixturePath(next, name)), expected)) {
        problems.push(
          `${file}: the upgrade to version ${next} no longer gives ${nextFile}. ` +
            "A published upgrade must keep giving the same result",
        );
        continue;
      }

      // 5. By the long way it arrives at the same as its counterpart of the current version.
      const last = fixturePath(currentVersion, name);
      if (!existsSync(last)) continue;
      try {
        const opened = doc.parse(raw);
        const saved = doc.serialize(opened.value);
        if (opened.upgradedFrom !== version || !isDeepStrictEqual(saved, readJson(last))) {
          problems.push(
            `${file}: does not open as fixtures/${kind}/v${currentVersion}-${name}.json`,
          );
        }
      } catch (error) {
        problems.push(`${file}: cannot be opened: ${String(error)}`);
      }
    }
  }
  return problems;
}

/** Checks all the registered documents and that there is nothing left over in the folders. */
export function checkRegistryContract(
  docs: readonly AnyDocument[],
  options: ContractOptions,
): string[] {
  const problems: string[] = [];
  const kinds = new Set<string>();
  for (const doc of docs) {
    if (kinds.has(doc.kind)) problems.push(`${doc.kind}: registered more than once`);
    kinds.add(doc.kind);
  }
  for (const doc of docs) problems.push(...checkDocumentContract(doc, options));
  for (const file of list(options.schemasDir)) {
    const match = SCHEMA_FILE.exec(file);
    if (!match?.[1] || !kinds.has(match[1])) {
      problems.push(`schemas/${file}: does not belong to a registered document`);
    }
  }
  for (const name of list(options.fixturesDir)) {
    if (!kinds.has(name)) {
      problems.push(`fixtures/${name}: does not belong to a registered document`);
    }
  }
  return problems;
}

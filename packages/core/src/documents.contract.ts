/**
 * Regla automática de versiones de esquema. La usa `documents.contract.test.ts` sobre los
 * documentos registrados, y `documents.contract-rule.test.ts` prueba la regla misma con
 * documentos inventados. No se exporta desde el índice del paquete: lee archivos.
 *
 * Para cada documento exige:
 * 1. Esquemas llanos: lo que valida el esquema es exactamente lo que dice su copia congelada.
 *    Quedan fuera las validaciones hechas con funciones, las que reescriben el valor, las
 *    expresiones regulares con banderas, los valores por defecto y los objetos que descartan
 *    claves desconocidas. Nada de eso se ve en la copia congelada y podría cambiar sin aviso.
 * 2. El esquema de cada versión coincide con su copia congelada en `schemas/<tipo>.v<N>.json`.
 *    Si alguien cambia una versión publicada, falla: hay que agregar una versión nueva.
 * 3. Toda versión tiene al menos un ejemplo en `fixtures/<tipo>/v<N>-<nombre>.json`.
 * 4. Cada ejemplo de una versión anterior tiene su par en la versión siguiente, con el mismo
 *    nombre, y ese par es exactamente lo que entrega la conversión. Así el resultado de cada
 *    conversión queda escrito y revisado, y no cambia después.
 * 5. Cada ejemplo se abre en la versión actual y, guardado de nuevo, queda igual al ejemplo
 *    de la versión actual.
 * 6. No sobran copias congeladas ni ejemplos de versiones o tipos que no existen.
 *
 * Con `update` escribe lo que falta (copias congeladas y pares de ejemplos). Nunca sobrescribe.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { type DocumentDefinition, SCHEMA_VERSION_KEY } from "./documents";

export interface ContractOptions {
  /** Carpeta de las copias congeladas: `<tipo>.v<N>.json`. */
  schemasDir: string;
  /** Carpeta de los ejemplos: `<tipo>/v<N>-<nombre>.json`. */
  fixturesDir: string;
  /** Escribe las copias congeladas y los pares de ejemplos que falten. */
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

/** La definición interna de un nodo de Zod (esquema o validación), si lo es. */
function zodDef(node: object): Record<string, unknown> | null {
  if (!("_zod" in node)) return null;
  const internals = node._zod;
  if (internals === null || typeof internals !== "object" || !("def" in internals)) return null;
  return isRecord(internals.def) ? internals.def : null;
}

// Tipos de esquema que hacen que leer y guardar no sean lo mismo, o que tapan un valor inválido.
const NOT_PLAIN_TYPES = new Set(["transform", "pipe", "catch", "default", "prefault", "custom"]);

/** Problemas que impiden que un esquema quede descrito del todo por su copia congelada. */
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
  // Pasa por texto para quedar igual a lo que se lee del archivo.
  return JSON.parse(JSON.stringify(z.toJSONSchema(schema, { target: "draft-2020-12" })));
}

/** Revisa un documento contra sus copias congeladas y ejemplos. Devuelve los problemas. */
export function checkDocumentContract(doc: AnyDocument, options: ContractOptions): string[] {
  const problems: string[] = [];
  const { kind, currentVersion } = doc;
  const versions = Object.keys(doc.versions)
    .map(Number)
    .sort((a, b) => a - b);

  // 1 y 2. Esquemas llanos e iguales a su copia congelada.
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

  // 6. No sobran copias congeladas.
  for (const file of list(options.schemasDir)) {
    const match = SCHEMA_FILE.exec(file);
    if (match?.[1] !== kind) continue;
    if (!versions.includes(Number(match[2]))) {
      problems.push(`${kind}: ${file} is the frozen copy of a version that no longer exists`);
    }
  }

  // 3 a 6. Ejemplos.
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
        // 5. Abrir y guardar un documento actual lo deja igual.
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

      // 4. El par en la versión siguiente es exactamente lo que entrega la conversión.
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

      // 5. Por el camino largo llega a lo mismo que su par de la versión actual.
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

/** Revisa todos los documentos registrados y que no sobre nada en las carpetas. */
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

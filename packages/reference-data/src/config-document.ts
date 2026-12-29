/** The command line configuration file: a JSON with its schema version. */
import { type Config, SCHEMA_VERSION, SIZES, type Size } from "./config";

/** The keys of the document. The type forces them to be those of `Config`, no more, no less. */
const KEYS: Record<keyof Config | "schemaVersion", true> = {
  schemaVersion: true,
  seed: true,
  from: true,
  cutoff: true,
  clock: true,
  currencyDecimals: true,
  size: true,
  missingDay: true,
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPreset = (name: string): name is keyof typeof SIZES => Object.hasOwn(SIZES, name);

/**
 * Reads the document. `size` may be the name of a size or its five numbers. A key that does not
 * exist is rejected: a misspelled name does not fall silently into the default value. The values
 * are checked afterwards by `resolveConfig`.
 */
export function parseConfigDocument(text: string): Config {
  const value: unknown = JSON.parse(text);
  if (!isObject(value)) throw new Error("La configuración debe ser un objeto");
  if (value.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(
      `Versión de configuración no conocida: ${String(value.schemaVersion)} (se lee la ${SCHEMA_VERSION})`,
    );
  }
  const unknown = Object.keys(value).filter((key) => !Object.hasOwn(KEYS, key));
  if (unknown.length > 0) throw new Error(`Claves que no existen: ${unknown.join(", ")}`);
  const { schemaVersion: _version, size, ...rest } = value;
  let resolvedSize: Size;
  if (typeof size === "string") {
    if (!isPreset(size)) {
      throw new Error(`size: "${size}" no es un tamaño (${Object.keys(SIZES).join(", ")})`);
    }
    resolvedSize = SIZES[size];
  } else if (isObject(size)) {
    resolvedSize = size as unknown as Size;
  } else {
    throw new Error("size: falta el tamaño");
  }
  if (!isObject(rest.clock)) throw new Error("clock: falta la regla de la hora local");
  return { ...rest, size: resolvedSize } as unknown as Config;
}

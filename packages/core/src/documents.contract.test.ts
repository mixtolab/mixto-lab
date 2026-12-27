/**
 * Regla automática de versiones de esquema sobre los documentos registrados. Qué exige está
 * escrito en `documents.contract.ts`; la regla misma se prueba en
 * `documents.contract-rule.test.ts`.
 *
 * Para congelar una versión nueva y escribir los pares de ejemplos que falten:
 * UPDATE_SCHEMAS=1 pnpm --filter @mixto/core test. Nunca sobrescribe un archivo existente.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkRegistryContract } from "./documents.contract";
import { DOCUMENTS } from "./registry";

const root = fileURLToPath(new URL("..", import.meta.url));
const repo = join(root, "..", "..");

/** Archivos de código del producto, sin pruebas. */
function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

describe("contrato de los documentos guardados", () => {
  it("todo documento registrado cumple la regla de versiones", () => {
    const problems = checkRegistryContract(DOCUMENTS, {
      schemasDir: join(root, "schemas"),
      fixturesDir: join(root, "fixtures"),
      update: process.env.UPDATE_SCHEMAS === "1",
    });
    expect(problems).toEqual([]);
  });

  it("todo documento definido en el repo está en el registro", () => {
    const calls = ["apps", "packages"]
      .flatMap((top) => sources(join(repo, top)))
      .flatMap((path) => readFileSync(path, "utf8").match(/\bdefineDocument\(/g) ?? []);
    expect(
      calls.length,
      "every defineDocument(...) must be listed in packages/core/src/registry.ts",
    ).toBe(DOCUMENTS.length);
  });
});

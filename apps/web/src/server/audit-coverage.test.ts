/**
 * "Todo cambio queda en la auditoría" (criterio de trazabilidad de F1, tarea 21, ADR 0124), en la
 * parte que se puede comprobar sin ejecutar nada: cada acción de la lista cerrada `AUDIT_ACTIONS`
 * tiene que nombrarse en alguna prueba que no sea esta. Una acción que se suma a la lista sin una
 * prueba que la dispare y lea su fila se queda sin red, y esta prueba lo dice con su nombre.
 *
 * Es una comprobación de lectura de texto: dice que la acción se nombra en una prueba, no que esa
 * prueba la dispare bien. Lo segundo lo hace cada prueba (por ejemplo `retention-and-audit.test.ts`).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AUDIT_ACTIONS } from "@mixto/core";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const THIS_FILE = fileURLToPath(import.meta.url);
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

function testFiles(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next" || name === ".git") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...testFiles(path));
    else if (TEST_FILE.test(name) && path !== THIS_FILE) found.push(path);
  }
  return found;
}

/** Los archivos de prueba que nombran la acción entre comillas. */
function namedIn(action: string, files: ReadonlyMap<string, string>): string[] {
  const quoted = [`"${action}"`, `'${action}'`, `\`${action}\``];
  return [...files]
    .filter(([, text]) => quoted.some((q) => text.includes(q)))
    .map(([file]) => file);
}

const files = new Map(
  [...testFiles(join(ROOT, "apps")), ...testFiles(join(ROOT, "packages"))].map((file) => [
    file,
    readFileSync(file, "utf8"),
  ]),
);

describe("la auditoría de F1", () => {
  it("cada acción de la lista cerrada se nombra en alguna prueba", () => {
    const sinPrueba = AUDIT_ACTIONS.filter((action) => namedIn(action, files).length === 0);
    expect(sinPrueba).toEqual([]);
    expect(AUDIT_ACTIONS.length).toBeGreaterThan(30);
  });

  it("el buscador distingue: una acción que ninguna prueba nombra se reporta (control)", () => {
    expect(namedIn("accion.inventada_que_nadie_prueba", files)).toEqual([]);
    expect(namedIn("workspace.created", files).length).toBeGreaterThan(0);
  });
});

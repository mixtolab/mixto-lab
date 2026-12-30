/**
 * "Every change stays in the audit" (traceability criterion of F1, task 21, ADR 0124), in the part
 * that can be checked without running anything: each action of the closed list `AUDIT_ACTIONS` has to
 * be named in some test other than this one. An action added to the list without a test that triggers
 * it and reads its row is left without a net, and this test says so with its name.
 *
 * It is a text-reading check: it says the action is named in a test, not that the test triggers it
 * well. The second is done by each test (for example `retention-and-audit.test.ts`).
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

/** The test files that name the action between quotes. */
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

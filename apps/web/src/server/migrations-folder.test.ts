import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrationsFolder } from "./migrations-folder";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("la carpeta de migraciones de la app", () => {
  it("desde apps/web del repositorio encuentra la de verdad", () => {
    const folder = migrationsFolder(process.cwd());
    expect(folder?.endsWith(join("packages", "db", "drizzle"))).toBe(true);
  });

  it("en la salida standalone la encuentra donde la deja `next.config.ts`", () => {
    const root = mkdtempSync(join(tmpdir(), "mixto-salida-"));
    made.push(root);
    mkdirSync(join(root, "packages", "db", "drizzle", "meta"), { recursive: true });
    writeFileSync(join(root, "packages", "db", "drizzle", "meta", "_journal.json"), "{}");
    mkdirSync(join(root, "apps", "web"), { recursive: true });
    expect(migrationsFolder(join(root, "apps", "web"))).toBe(
      join(root, "packages", "db", "drizzle"),
    );
  });

  it("si no está, devuelve `undefined`: la app no arranca y no compara contra otra cosa", () => {
    const root = mkdtempSync(join(tmpdir(), "mixto-salida-"));
    made.push(root);
    mkdirSync(join(root, "apps", "web"), { recursive: true });
    expect(migrationsFolder(join(root, "apps", "web"))).toBeUndefined();
  });
});

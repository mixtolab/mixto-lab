/** The gallery lives apart from the product: nobody declares or imports it. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const SKIP = new Set(["node_modules", ".next", ".turbo", "dist"]);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name)) return [];
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return /\.([cm]?[jt]sx?|json|css)$/.test(entry.name) ? [full] : [];
  });
}

const product = [
  join(REPO, "apps/web"),
  ...readdirSync(join(REPO, "packages")).map((name) => join(REPO, "packages", name)),
  join(REPO, "deploy"),
].filter((dir) => existsSync(dir));

describe("la galería vive aparte del producto", () => {
  it("ningún paquete del producto la nombra ni entra a su carpeta", () => {
    const sources = product.flatMap(files);
    expect(sources.length).toBeGreaterThan(200);
    const found = sources.filter((file) => /chart-gallery/.test(readFileSync(file, "utf8")));
    expect(found).toEqual([]);
  });
});

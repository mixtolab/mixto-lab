import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PACKAGE_NAME, scriptedEngine } from "./index";

const root = fileURLToPath(new URL("../../../", import.meta.url));

function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", ".next", "dist"].includes(entry.name)) return [];
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|tsx|mts|mjs)$/.test(entry.name) ? [path] : [];
  });
}

describe("agent", () => {
  it("carga el paquete", () => {
    expect(PACKAGE_NAME).toBe("@mixto/agent");
  });
});

describe("the engine contract", () => {
  it("is the only door to the model library", () => {
    const importers = [...sources(join(root, "packages")), ...sources(join(root, "apps"))]
      .filter((path) => /from "@earendil-works\//.test(readFileSync(path, "utf8")))
      .map((path) => path.slice(root.length));
    expect(importers).toEqual(["packages/agent/src/pi-engine.ts"]);
  });

  it("has a scripted model that records what would have left", async () => {
    const engine = scriptedEngine("one", (request) => request.message.toUpperCase());
    expect((await engine.complete({ instructions: "i", message: "a" })).text).toBe("one");
    expect((await engine.complete({ instructions: "i", message: "b" })).text).toBe("B");
    expect(engine.requests.map((r) => r.message)).toEqual(["a", "b"]);
  });
});

/** The suite's command: what it loads, what it prints and what it exits with. */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { createMemorySqlConnector, memoryHarness, memorySqlHarness } from "../testing";
import { runConformanceCommand } from "./command";

function io(modules: Record<string, Record<string, unknown>> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const loaded: string[] = [];
  return {
    out,
    err,
    loaded,
    io: {
      out: (line: string) => out.push(line),
      err: (line: string) => err.push(line),
      load: async (specifier: string) => {
        loaded.push(specifier);
        const name = Object.keys(modules).find((file) => specifier.endsWith(file));
        if (name === undefined) throw new Error(`cannot find ${specifier}`);
        return modules[name] ?? {};
      },
    },
  };
}

const ENV = { INIT_CWD: "/repo" };

describe("comando conformance", () => {
  it("prueba el arnés que se nombra y sale con 0 si pasa", { timeout: 30_000 }, async () => {
    const run = io({ "harness.ts": { memorySqlHarness, otro: 1 } });
    const code = await runConformanceCommand(["harness.ts#memorySqlHarness"], ENV, run.io);
    expect(code).toBe(0);
    expect(run.loaded).toEqual(["file:///repo/harness.ts"]);
    expect(run.out.join("\n")).toContain("Connector conformance: memory-sql 1.0.0");
    // Of the 27, one does not apply to a sql connector: it has no read options.
    expect(run.out.join("\n")).toContain("Passed: 26 passed, 0 failed, 2 skipped.");
  });

  it("usa la exportación por defecto, o la única que hay", { timeout: 30_000 }, async () => {
    const byDefault = io({ "a.ts": { default: memorySqlHarness(), otro: 1 } });
    expect(await runConformanceCommand(["a.ts", "--only", "manifest"], ENV, byDefault.io)).toBe(0);
    const single = io({ "b.ts": { memorySqlHarness } });
    expect(await runConformanceCommand(["b.ts", "--only", "manifest"], ENV, single.io)).toBe(0);
  });

  it("sale con 1 si algo falla, y dice qué", { timeout: 30_000 }, async () => {
    // Without the saved example of version 1.
    const broken = () => memoryHarness({ connector: createMemorySqlConnector });
    const run = io({ "rota.ts": { broken } });
    const code = await runConformanceCommand(
      ["rota.ts", "--only", "settings_versions"],
      ENV,
      run.io,
    );
    expect(code).toBe(1);
    expect(run.out.join("\n")).toContain("FAIL  settings_versions");
    expect(run.out.join("\n")).toContain("missing a stored example for settings version 1");
  });

  it("sale con 2 si el comando está mal escrito", async () => {
    const cases: string[][] = [
      [],
      ["a.ts", "b.ts"],
      ["a.ts", "--rapido"],
      ["a.ts", "--only", "no_existe"],
      ["a.ts", "--only"],
    ];
    for (const argv of cases) {
      const run = io();
      expect(await runConformanceCommand(argv, ENV, run.io)).toBe(2);
      expect(run.err.join("\n")).toContain("usage:");
    }
  });

  it("sale con 2 si el módulo no se carga o no exporta un arnés", async () => {
    const missing = io();
    expect(await runConformanceCommand(["no-esta.ts"], ENV, missing.io)).toBe(2);
    expect(missing.err.join("\n")).toContain("could not load");

    const ambiguous = io({ "dos.ts": { uno: 1, dos: 2 } });
    expect(await runConformanceCommand(["dos.ts"], ENV, ambiguous.io)).toBe(2);
    expect(ambiguous.err.join("\n")).toContain("one of: uno, dos");

    const notHarness = io({ "x.ts": { valor: { connector: 1 } } });
    expect(await runConformanceCommand(["x.ts#valor"], ENV, notHarness.io)).toBe(2);
    expect(notHarness.err.join("\n")).toContain("is not a conformance harness");

    const throws = io({
      "y.ts": {
        armar: () => {
          throw new Error("sin fuente");
        },
      },
    });
    expect(await runConformanceCommand(["y.ts#armar"], ENV, throws.io)).toBe(2);
    expect(throws.err.join("\n")).toContain("failed to build");
  });

  it("termina aunque el conector deje algo vivo", { timeout: 60_000 }, async () => {
    // The real command, in its own process: it is the process that cannot be left hanging.
    const file = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        "--import",
        "tsx",
        file("./main.ts"),
        file("./testdata/leaky-harness.ts"),
        "--only",
        "catalog",
      ],
      { timeout: 30_000, env: { ...process.env, INIT_CWD: undefined } },
    );
    expect(stdout).toContain("PASS  catalog");
    expect(stdout).toContain("Passed: 1 passed, 0 failed");
  });

  it("lee una ruta absoluta tal cual", async () => {
    const run = io({ "/otra/arnes.ts": { memorySqlHarness } });
    await runConformanceCommand(["/otra/arnes.ts", "--only", "manifest"], ENV, run.io);
    expect(run.loaded).toEqual(["file:///otra/arnes.ts"]);
  });
});

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { setZodJitless } from "./zod-jitless";

const APP = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Runs `body` in a Node process of its own, with the installed Zod and the real function: Zod is
 * loaded once per process, so each load order needs a new one.
 */
function inFreshProcess(body: string): string {
  const script = `const setZodJitless = ${setZodJitless.toString()};\n${body}`;
  return execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: APP,
    encoding: "utf8",
    timeout: 30_000,
  }).trim();
}

describe("zod sin armar validadores con Function", () => {
  const READ = 'const { z } = await import("zod"); console.log(String(z.config().jitless));';

  it("sin ponerlo, la Zod instalada no viene así", () => {
    expect(inFreshProcess(READ)).toBe("undefined");
  });

  it("puesto antes de cargar Zod, Zod lo respeta", () => {
    expect(inFreshProcess(`setZodJitless();\n${READ}`)).toBe("true");
  });

  it("puesto después de cargar Zod, también", () => {
    const after = `const { z } = await import("zod"); setZodJitless(); console.log(String(z.config().jitless));`;
    expect(inFreshProcess(after)).toBe("true");
  });
});

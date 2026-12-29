/**
 * `register()` changes the process console before loading the start (ADR 0123): what Next prints
 * afterwards, an uncaught error included, comes out masked by the log. The start is replaced by one
 * that looks, on loading, whether the console was already changed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const CONSOLE_KEY = Symbol.for("mixto.log.console");

/** Undoes the console change if a test made it. */
function restoreConsole(): void {
  const restore: unknown = Reflect.get(console, CONSOLE_KEY);
  if (typeof restore === "function") Reflect.apply(restore, undefined, []);
}

afterEach(() => {
  restoreConsole();
  vi.doUnmock("./instrumentation-node");
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function registerWith(runtime: string): Promise<{ changedBeforeStart: boolean[] }> {
  const changedBeforeStart: boolean[] = [];
  vi.doMock("./instrumentation-node", () => {
    changedBeforeStart.push(typeof Reflect.get(console, CONSOLE_KEY) === "function");
    return {};
  });
  vi.stubEnv("NEXT_RUNTIME", runtime);
  vi.resetModules();
  const { register } = await import("./instrumentation");
  await register();
  return { changedBeforeStart };
}

describe("register", () => {
  it("en Node cambia la consola antes de arrancar la app", async () => {
    // The `log` there was before (here, one that looks; in the app, Next's) receives the masked
    // line.
    const previous = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const { changedBeforeStart } = await registerWith("nodejs");
      expect(changedBeforeStart).toEqual([true]);
      console.log("token=token-inventado-4204");
      expect(previous).toHaveBeenCalledOnce();
      const line = String(previous.mock.calls[0]?.[0]);
      expect(line).not.toContain("token-inventado-4204");
      expect(JSON.parse(line)).toMatchObject({ msg: "console.log", text: "token=[redacted]" });
    } finally {
      restoreConsole();
      previous.mockRestore();
    }
  });

  it("fuera de Node no cambia nada ni arranca la app de Node", async () => {
    const { changedBeforeStart } = await registerWith("edge");
    expect(changedBeforeStart).toEqual([]);
    expect(Reflect.get(console, CONSOLE_KEY)).toBeUndefined();
  });
});

/**
 * `register()` cambia la consola del proceso antes de cargar el arranque (ADR 0123): lo que
 * Next imprima después, un error sin atrapar incluido, sale tapado por el registro. El arranque se
 * reemplaza por uno que mira, al cargarse, si la consola ya estaba cambiada.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const CONSOLE_KEY = Symbol.for("mixto.log.console");

/** Deshace el cambio de la consola si una prueba lo hizo. */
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
    // El `log` que había antes (aquí, uno que mira; en la app, el de Next) recibe la línea tapada.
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

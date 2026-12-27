import { describe, expect, it } from "vitest";
import { runCheckConfigCommand } from "./check-config";

const valid = {
  DATABASE_URL: "postgres://app:clave-inventada-5521@localhost/app",
  APP_URL: "https://bi.example.test",
  AUTH_SECRET: "a".repeat(32),
  TICK_SECRET: "b".repeat(32),
  MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  FILES_DIR: "/tmp/files",
};

function check(env: Record<string, string>) {
  const lines: string[] = [];
  const code = runCheckConfigCommand({ ...valid, ...env }, (line) => lines.push(line));
  return { code, output: lines.join("\n") };
}

describe("check-config, lo que corre install.sh antes de detener la app", () => {
  it("con una configuración que arranca, termina con 0 y no escribe nada", () => {
    expect(check({})).toEqual({ code: 0, output: "" });
  });

  it("con la base en otra máquina sin cifrar, lo dice sin repetir la clave", () => {
    const { code, output } = check({
      DATABASE_URL: "postgres://app:clave-inventada-5521@base.example.test:5432/app",
    });
    expect(code).toBe(1);
    expect(output).toContain("DATABASE_URL has no TLS to base.example.test");
    expect(output).not.toContain("clave-inventada-5521");
  });

  it("con los certificados apagados o una variable que falta, termina con 1 y la nombra", () => {
    const off = check({ NODE_TLS_REJECT_UNAUTHORIZED: "0" });
    expect(off.code).toBe(1);
    expect(off.output).toContain("NODE_TLS_REJECT_UNAUTHORIZED is 0");
    const missing = check({ TICK_SECRET: "" });
    expect(missing.code).toBe(1);
    expect(missing.output).toContain("TICK_SECRET is missing");
  });
});

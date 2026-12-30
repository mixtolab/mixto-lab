/**
 * The variables of the installation's own services (ADR 0121): `CONNECTOR_INSTALLATION_SERVICES`,
 * `CONNECTOR_INSTALLATION_ALLOW` and `PORT`. A badly written one does not let it start and the
 * error names the variable.
 */
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";
import { AppError } from "./errors";

const valid = {
  DATABASE_URL: "postgres://app:app@localhost:5432/app",
  APP_URL: "https://bi.example.test",
  AUTH_SECRET: "a".repeat(32),
  TICK_SECRET: "b".repeat(32),
  MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  FILES_DIR: "/var/lib/app/files",
};

function problemsOf(env: Record<string, string | undefined>) {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return (error as AppError).details.problems as { variable: string; problem: string }[];
  }
  throw new Error("expected loadConfig to throw");
}

describe("los servicios de la instalación en la configuración", () => {
  it("de fábrica: nada declarado, nada abierto, y la app en el 3000 como Next", () => {
    const config = loadConfig(valid);
    expect(config.CONNECTOR_INSTALLATION_SERVICES).toEqual([]);
    expect(config.CONNECTOR_INSTALLATION_ALLOW).toEqual([]);
    expect(config.PORT).toBe(3000);
    // An empty `PORT=`, as it comes in `.env.example`, is the same as not setting it.
    expect(loadConfig({ ...valid, PORT: "" }).PORT).toBe(3000);
  });

  it("lee las listas, en minúsculas, y el puerto", () => {
    const config = loadConfig({
      ...valid,
      CONNECTOR_INSTALLATION_SERVICES: "App, proxy:8080 ,10.0.0.5:5432, [fd00::5]:80",
      CONNECTOR_INSTALLATION_ALLOW: "Database, files",
      PORT: "3100",
    });
    expect(config.CONNECTOR_INSTALLATION_SERVICES).toEqual([
      "app",
      "proxy:8080",
      "10.0.0.5:5432",
      "[fd00::5]:80",
    ]);
    expect(config.CONNECTOR_INSTALLATION_ALLOW).toEqual(["database", "files"]);
    expect(config.PORT).toBe(3100);
  });

  it("una entrada mal escrita no deja arrancar y nombra la variable", () => {
    expect(
      problemsOf({ ...valid, CONNECTOR_INSTALLATION_SERVICES: "proxy, http://app:3000" }),
    ).toEqual([
      {
        variable: "CONNECTOR_INSTALLATION_SERVICES",
        problem:
          "must be a comma-separated list of server names or IP addresses, each with an optional port, like proxy, proxy:8080, 10.0.0.5:5432 or [fd00::5]:8080",
      },
    ]);
    expect(problemsOf({ ...valid, CONNECTOR_INSTALLATION_ALLOW: "database, listener" })).toEqual([
      {
        variable: "CONNECTOR_INSTALLATION_ALLOW",
        problem: "must be a comma-separated list of database, files, cache, app",
      },
    ]);
    for (const port of ["0", "65536", "tres mil", "3000.5"]) {
      expect(
        problemsOf({ ...valid, PORT: port }).map((p) => p.variable),
        port,
      ).toEqual(["PORT"]);
    }
  });
});

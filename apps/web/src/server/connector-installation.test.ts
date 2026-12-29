/**
 * The list of the installation's own services, built from the configuration (ADR 0121). Each server comes
 * from whoever connects: the database, from the Postgres driver; the store, from the store itself. The
 * addresses, names and keys are made up.
 */
import { createGuardedNetwork, type Resolver } from "@mixto/connectors/network";
import { createLogger, isAppError, loadConfig } from "@mixto/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectorInstallation, connectorNetworkOptions } from "./connector-network";

const valid = {
  DATABASE_URL: "postgres://app:clave-inventada-1@base.instalacion.test:6543/app",
  APP_URL: "https://bi.instalacion.test",
  AUTH_SECRET: "a".repeat(32),
  TICK_SECRET: "b".repeat(32),
  MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  FILES_DIR: "/tmp/files",
};

beforeEach(() => {
  // What the database driver reads from the environment: that the test machine does not decide it.
  for (const name of ["PGSSLMODE", "PGHOST", "PGPORT"]) vi.stubEnv(name, "");
});
afterEach(() => vi.unstubAllEnvs());

describe("de dónde sale cada servicio", () => {
  it("la base, el almacén, la caché, la app y su puerto, y lo declarado", () => {
    const config = loadConfig({
      ...valid,
      FILES_DRIVER: "s3",
      S3_ENDPOINT: "http://almacen.instalacion.test:9000",
      S3_BUCKET: "mixto",
      S3_REGION: "region-1",
      S3_URL_STYLE: "virtual",
      S3_ACCESS_KEY_ID: "id",
      S3_SECRET_ACCESS_KEY: "clave-s3-inventada",
      PLAINTEXT_NETWORKS: "almacen.instalacion.test,cache.instalacion.test",
      CACHE_DRIVER: "redis",
      REDIS_URL: "redis://:clave-redis@cache.instalacion.test:6380",
      PORT: "3100",
      CONNECTOR_INSTALLATION_SERVICES: "app, proxy:8080",
    });
    expect(connectorInstallation(config).destinations).toEqual([
      { service: "database", host: "base.instalacion.test", port: 6543 },
      { service: "files", host: "almacen.instalacion.test", port: 9000 },
      { service: "files", host: "mixto.almacen.instalacion.test", port: 9000 },
      { service: "cache", host: "cache.instalacion.test", port: 6380 },
      { service: "app", host: "bi.instalacion.test", port: 443 },
      { service: "listener", host: null, port: 3100 },
      { service: "declared", host: "app", port: null },
      { service: "declared", host: "proxy", port: 8080 },
    ]);
  });

  it("la base es la que abre el conductor: `?host=`, `PGPORT` y un socket cuentan", () => {
    const of = (env: Record<string, string>) =>
      connectorInstallation(loadConfig({ ...valid, ...env })).destinations[0];
    expect(
      of({ DATABASE_URL: "postgres://app:clave@localhost/app?host=otra.instalacion.test" }),
    ).toEqual({ service: "database", host: "otra.instalacion.test", port: 5432 });
    vi.stubEnv("PGPORT", "7000");
    expect(of({ DATABASE_URL: "postgres://app:clave@base.instalacion.test/app" })).toEqual({
      service: "database",
      host: "base.instalacion.test",
      port: 7000,
    });
    expect(
      of({
        DATABASE_URL: "postgres://app:clave@localhost/app?host=/var/run/postgresql&port=5433",
      }),
    ).toEqual({ service: "database", host: null, port: 5433 });
  });

  it("CONNECTOR_INSTALLATION_ALLOW deja afuera solo lo que nombra", () => {
    const config = loadConfig({
      ...valid,
      CONNECTOR_INSTALLATION_ALLOW: "database",
      CONNECTOR_INSTALLATION_SERVICES: "proxy",
    });
    expect(connectorInstallation(config).destinations.map((one) => one.service)).toEqual([
      "app",
      "listener",
      "declared",
    ]);
  });

  it("una base que el conductor no sabe abrir detiene el arranque, sin la dirección", () => {
    let caught: unknown;
    try {
      connectorInstallation(
        loadConfig({
          ...valid,
          DATABASE_URL:
            "postgres://app:clave-inventada-1@base.instalacion.test/app?sslmode=verify-full&sslrootcert=/no/existe/ca.pem",
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(isAppError(caught) && caught.code).toBe("config_invalid");
    expect(isAppError(caught) && caught.details.problems).toEqual([
      {
        variable: "DATABASE_URL",
        problem: "could not be read by the database driver: check its sslmode and ssl settings",
      },
    ]);
    expect(String(isAppError(caught) && caught.message)).not.toContain("clave-inventada-1");
  });
});

describe("la puerta de la app", () => {
  const names: Record<string, readonly string[]> = {
    "base.instalacion.test": ["10.0.0.5"],
    "bi.instalacion.test": ["10.0.0.7"],
    proxy: ["10.0.0.8"],
  };
  const resolve: Resolver = async (host) => {
    const found = names[host];
    if (!found) {
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
    }
    return found;
  };

  function networkFor(env: Record<string, string>, lines: string[] = []) {
    const config = loadConfig({ ...valid, ...env });
    const logger = createLogger({ level: "info", sink: (line) => lines.push(line) });
    return createGuardedNetwork({
      ...connectorNetworkOptions(config, logger),
      resolve,
      localAddresses: () => [],
    });
  }

  async function reach(
    network: ReturnType<typeof createGuardedNetwork>,
    host: string,
    port: number,
  ): Promise<string> {
    try {
      await network.endpoint({ host, port });
      return "allowed";
    } catch (error) {
      return error instanceof Error && "sourceMessage" in error
        ? String(error.sourceMessage)
        : String(error);
    }
  }

  it("`database` abre solo la base: el puerto de la app y lo declarado siguen cerrados", async () => {
    const env = {
      DATABASE_URL: "postgres://app:clave@localhost:5595/app",
      APP_URL: "http://localhost:3100",
      PORT: "3100",
      CONNECTOR_INSTALLATION_SERVICES: "proxy, 127.0.0.1:9100",
    };
    const closed = networkFor(env);
    expect(await reach(closed, "127.0.0.1", 5595)).toMatch(/this installation's database/);
    const open = networkFor({ ...env, CONNECTOR_INSTALLATION_ALLOW: "database" });
    expect(await reach(open, "127.0.0.1", 5595)).toBe("allowed");
    expect(await reach(open, "127.0.0.1", 3100)).toMatch(/this installation's app/);
    expect(await reach(open, "127.0.0.1", 9100)).toMatch(/a service of this installation/);
    expect(await reach(open, "proxy", 22)).toMatch(/a service of this installation/);
  });

  it("una base escrita como 0.0.0.0 es la de esta máquina: no se alcanza por 127.0.0.1", async () => {
    // The database driver connects to `0.0.0.0` and reaches this machine: the list knows it.
    const env = { DATABASE_URL: "postgres://app:clave@0.0.0.0:5595/app" };
    expect(connectorInstallation(loadConfig({ ...valid, ...env })).destinations[0]).toEqual({
      service: "database",
      host: null,
      port: 5595,
    });
    const network = networkFor({ ...env, CONNECTOR_INSTALLATION_ALLOW: "app" });
    expect(await reach(network, "127.0.0.1", 5595)).toMatch(/this installation's database/);
    expect(await reach(network, "::1", 5595)).toMatch(/this installation's database/);
    expect(await reach(network, "127.0.0.1", 5596)).toBe("allowed");
  });

  it("un nombre de la lista que no resuelve queda en el registro, con su variable", async () => {
    const lines: string[] = [];
    const network = networkFor(
      { CONNECTOR_INSTALLATION_SERVICES: "no-existe.instalacion.test" },
      lines,
    );
    // To the person, the variable and the code; the name belongs to the installation and goes only
    // to the log.
    expect(await reach(network, "10.0.0.50", 5432)).toBe(
      "a server name from CONNECTOR_INSTALLATION_SERVICES could not be resolved (ENOTFOUND): connections cannot be checked until it resolves, and this installation's log says which name it is",
    );
    const entries = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(entries).toEqual([
      expect.objectContaining({
        level: "warn",
        msg: "connector.installation_unresolved",
        host: "no-existe.instalacion.test",
        service: "declared",
        variable: "CONNECTOR_INSTALLATION_SERVICES",
        code: "ENOTFOUND",
      }),
    ]);
  });
});

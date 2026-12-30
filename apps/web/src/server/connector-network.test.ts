/**
 * The connectors' network gateway, built from the installation configuration. The addresses are
 * from ranges reserved for examples or from those one wants to test.
 */
import { isAppError, loadConfig } from "@mixto/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectorNetworkPolicy } from "./connector-network";

const valid = {
  DATABASE_URL: "postgres://app:app@localhost:5432/app",
  // The network builds the list of the installation services (ADR 0121), and with a private network
  // as destination resolves their names with the system resolver: the app is named by one that
  // resolves without going out to the network. A name that does not resolve rejects the attempt
  // (`connector-installation.test.ts`).
  APP_URL: "https://localhost:8443",
  AUTH_SECRET: "a".repeat(32),
  TICK_SECRET: "b".repeat(32),
  MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  FILES_DIR: "/tmp/files",
};

const holder = globalThis as typeof globalThis & { __mixtoConnectorNetwork?: unknown };

/**
 * Builds the network as the app builds it, from the process variables. The modules are loaded again
 * so the configuration and the network are not kept from one test to another; that is why the error
 * is read with the freshly loaded module.
 */
async function networkWith(env: Record<string, string>) {
  vi.resetModules();
  delete holder.__mixtoConnectorNetwork;
  for (const [k, v] of Object.entries({ ...valid, ...env })) vi.stubEnv(k, v);
  const { getConnectorNetwork } = await import("./connector-network");
  const { toSourceErrorData } = await import("@mixto/connectors");
  const network = getConnectorNetwork();
  return async (host: string, port: number): Promise<string> => {
    try {
      await network.endpoint({ host, port });
      return "allowed";
    } catch (error) {
      const data = toSourceErrorData(error);
      if (data === null) throw error;
      return `${data.errorClass}: ${data.sourceMessage ?? ""}`;
    }
  };
}

afterEach(() => {
  delete holder.__mixtoConnectorNetwork;
  vi.unstubAllEnvs();
});

describe("la red de los conectores en la app", () => {
  it("por defecto llega a redes privadas y a esta máquina, nunca a los metadatos", async () => {
    const reach = await networkWith({});
    expect(await reach("10.20.30.40", 5432)).toBe("allowed");
    // This machine's 5432 is the app database (`DATABASE_URL`, ADR 0121): another port is fine.
    expect(await reach("127.0.0.1", 5433)).toBe("allowed");
    expect(await reach("127.0.0.1", 5432)).toBe(
      "configuration: 127.0.0.1 leads to this installation's database, which connections cannot reach",
    );
    expect(await reach("169.254.169.254", 80)).toBe(
      "configuration: 169.254.169.254 leads to a cloud metadata address, which connections cannot reach",
    );
  });

  it("con deny no llega a redes privadas, y la lista bloqueada se suma", async () => {
    const reach = await networkWith({
      CONNECTOR_PRIVATE_NETWORKS: "deny",
      CONNECTOR_BLOCKED_NETWORKS: "198.51.100.0/24, 5.6.7.0/24",
    });
    expect(await reach("10.20.30.40", 5432)).toMatch(/leads to a private network/);
    expect(await reach("5.6.7.8", 443)).toMatch(/leads to an address this installation blocks/);
    expect(await reach("5.6.8.1", 443)).toBe("allowed");
  });

  it("con una lista llega solo a esos rangos privados", async () => {
    const reach = await networkWith({ CONNECTOR_PRIVATE_NETWORKS: "10.20.0.0/16" });
    expect(await reach("10.20.30.40", 5432)).toBe("allowed");
    expect(await reach("10.21.0.1", 5432)).toMatch(/leads to a private network/);
  });

  it("arma la regla desde la configuración ya validada", () => {
    expect(connectorNetworkPolicy(loadConfig(valid)).privateNetworks).toBe("allow");
    expect(
      connectorNetworkPolicy(loadConfig({ ...valid, CONNECTOR_PRIVATE_NETWORKS: "DENY" }))
        .privateNetworks,
    ).toBe("deny");
  });

  it("un rango que no se puede leer detiene el arranque y nombra la variable", () => {
    let caught: unknown;
    try {
      connectorNetworkPolicy({
        CONNECTOR_PRIVATE_NETWORKS: ["10.0.0.0/8", "nada"],
        CONNECTOR_BLOCKED_NETWORKS: [],
      });
    } catch (error) {
      caught = error;
    }
    expect(isAppError(caught) && caught.code).toBe("config_invalid");
    expect(isAppError(caught) && caught.details.problems).toEqual([
      {
        variable: "CONNECTOR_PRIVATE_NETWORKS",
        problem: '"nada" is not an IP address or range like 10.0.0.0/8',
      },
    ]);
  });
});

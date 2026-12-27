/**
 * La puerta a la red de los conectores, armada desde la configuración de la instalación. Las
 * direcciones son de rangos reservados para ejemplos o de los que se quiere probar.
 */
import { isAppError, loadConfig } from "@mixto/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectorNetworkPolicy } from "./connector-network";

const valid = {
  DATABASE_URL: "postgres://app:app@localhost:5432/app",
  // La red arma la lista de los servicios de la instalación (ADR 0121), y con una red privada
  // como destino resuelve sus nombres con el resolvedor del sistema: la app se nombra por uno que
  // se resuelve sin salir a la red. Un nombre que no se resuelve rechaza el intento
  // (`connector-installation.test.ts`).
  APP_URL: "https://localhost:8443",
  AUTH_SECRET: "a".repeat(32),
  TICK_SECRET: "b".repeat(32),
  MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  FILES_DIR: "/tmp/files",
};

const holder = globalThis as typeof globalThis & { __mixtoConnectorNetwork?: unknown };

/**
 * Arma la red como la arma la app, desde las variables del proceso. Los módulos se cargan de
 * nuevo para que la configuración y la red no queden guardadas de una prueba a otra; por eso el
 * error se lee con el módulo recién cargado.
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
    // El 5432 de esta máquina es la base de la app (`DATABASE_URL`, ADR 0121): otro puerto sí.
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

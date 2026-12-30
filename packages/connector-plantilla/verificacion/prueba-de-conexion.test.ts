/**
 * The template's connection test with a source that fails in ways the conformance suite does not
 * provoke (review of task 20, ADR 0044). This folder (`verificacion/`) is not copied into a new
 * connector: here the template itself is tested, not a connector that starts from it.
 *
 * The contract says that `test` does not throw because of a source problem: it reports it in the
 * step that failed. The suite only sees the happy path of `detectWrite`.
 */
import { SourceError } from "@mixto/connectors";
import { createTestContext } from "@mixto/connectors/testing";
import { describe, expect, it } from "vitest";
import { createPlantillaConnector } from "../src/connector";
import type { SourceDriver, SourceLink } from "../src/source";

const CONFIG = {
  host: "datos.ejemplo.test",
  port: 7000,
  user: "lectora",
  password: "clave-7f3a-x",
};

/** A source that accepts everything, except what each test changes. */
function driverWith(over: Partial<SourceLink>): SourceDriver {
  const link: SourceLink = {
    authenticate: async () => {},
    checkRead: async () => {},
    detectWrite: async () => "not_detected",
    version: () => "fuente 1.0",
    catalog: async () => ({ resources: [], truncated: false }),
    scan: async () => {
      throw new Error("esta prueba no lee recursos");
    },
    close: async () => {},
    ...over,
  };
  return {
    resolve: async () => ({ host: "10.20.30.40", port: 7000, serverName: CONFIG.host }),
    connect: async () => link,
  };
}

const context = () => createTestContext({ hosts: { [CONFIG.host]: "10.20.30.40" } });

describe("la prueba de conexión de la plantilla", () => {
  it("si la fuente no puede decir si la cuenta escribe, la prueba pasa y lo deja como desconocido", async () => {
    const connector = createPlantillaConnector({
      driver: driverWith({
        detectWrite: async () => {
          throw new SourceError("unavailable", "The source did not answer", {
            sourceMessage: "timeout al preguntar por los permisos",
          });
        },
      }),
    });
    const report = await connector.test(CONFIG, context());
    expect(report.ok).toBe(true);
    expect(report.writeAccess).toBe("unknown");
    expect(report.steps.find((step) => step.step === "write_check")?.status).toBe("skipped");
    expect(report.sourceVersion).toBe("fuente 1.0");
  });

  it("una falla del propio conector sí se lanza, y la conexión se cierra", async () => {
    let closed = 0;
    const connector = createPlantillaConnector({
      driver: driverWith({
        detectWrite: async () => {
          throw new TypeError("un error de programación");
        },
        close: async () => {
          closed += 1;
        },
      }),
    });
    await expect(connector.test(CONFIG, context())).rejects.toThrow("un error de programación");
    expect(closed).toBe(1);
  });

  it("un paso que falla se informa y corta los siguientes, sin lanzar", async () => {
    const connector = createPlantillaConnector({
      driver: driverWith({
        authenticate: async () => {
          throw new SourceError("authentication", "The source rejected the credential");
        },
      }),
    });
    const report = await connector.test(CONFIG, context());
    expect(report.ok).toBe(false);
    expect(report.steps.map((step) => [step.step, step.status])).toEqual([
      ["resolve", "passed"],
      ["connect", "passed"],
      ["authenticate", "failed"],
    ]);
  });
});

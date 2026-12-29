/**
 * Two things the second round of the contract closed in the template (ADR 0066). This folder
 * (`verificacion/`) is not copied into a new connector: here the template itself is tested.
 *
 * - The `read` options are validated against the manifest before calling the connector. The
 *   template accepted `firstRows: 0` (it delivered a row) and `1.5` (it could deliver two), although
 *   its manifest asks for an integer of 1 or more.
 * - A local source, without network or credential, does not have to invent a network destination:
 *   its driver
 *   delivers `open` and the connection test reports only the steps that apply to it.
 */
import type { AnyConnector, ConnectorNetwork, ResultCursor, Row } from "@mixto/connectors";
import { conformanceFixture, runConformance } from "@mixto/connectors/conformance";
import { createTestContext } from "@mixto/connectors/testing";
import { describe, expect, it } from "vitest";
import { createPlantillaConnector } from "../src/connector";
import type { LocalDriver, SourceLink } from "../src/source";
import { plantillaHarness } from "../src/testing";

const LIMITS = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 60_000 };
const call = () => ({ signal: new AbortController().signal });

async function readAll(cursor: ResultCursor): Promise<Row[]> {
  const rows: Row[] = [];
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      rows.push(...batch);
    }
  } finally {
    await cursor.close();
  }
  return rows;
}

describe("las opciones de una lectura", () => {
  /** The template on its fake source, with the suite data loaded. */
  async function open() {
    const harness = plantillaHarness();
    const source = await harness.start(conformanceFixture());
    const context = { ...createTestContext(), network: source.network };
    const session = await harness.connector.open(source.config, context);
    const { read } = session;
    if (!read) throw new Error("la sesión no trae read");
    const long = source.read?.("long");
    if (!long) throw new Error("el arnés no dice cómo leer la tabla larga");
    const reading = (options: Record<string, unknown>) =>
      // What arrives from outside may not have the shape the type promises.
      read.call(session, { ...long, options: options as never, limits: LIMITS }, call());
    return { session, source, reading };
  }

  it("`firstRows` en 0 y en 1,5 se rechazan, sin leer nada", async () => {
    const { session, source, reading } = await open();
    for (const [firstRows, problem] of [
      [0, "too_small"],
      [1.5, "invalid_type"],
      [-3, "too_small"],
      ["2", "invalid_type"],
    ] as const) {
      await expect(reading({ firstRows }), String(firstRows)).rejects.toMatchObject({
        code: "validation_failed",
        details: { reason: "invalid_fields", problems: [{ field: "firstRows", problem }] },
      });
    }
    await expect(reading({ otra: 1 })).rejects.toMatchObject({
      code: "validation_failed",
      details: { problems: [{ field: "otra", problem: "unknown_field" }] },
    });
    await session.close();
    await source.stop();
  });

  it("un entero de 1 o más corta ahí, y sin la opción llegan todas las filas", async () => {
    const { session, source, reading } = await open();
    expect(await readAll(await reading({ firstRows: 1 }))).toHaveLength(1);
    expect(await readAll(await reading({ firstRows: 7 }))).toHaveLength(7);
    expect(await readAll(await reading({}))).toHaveLength(250);
    await session.close();
    await source.stop();
  });
});

describe("una fuente local, sin red ni credencial", () => {
  /** A fake local driver: a "file" with a table, which exists or not according to the path. */
  function localDriver(calls: string[]): LocalDriver {
    return {
      async open(config) {
        calls.push(`open:${config.host}`);
        const link: SourceLink = {
          // Without `authenticate`: this source has no credential.
          checkRead: async () => {},
          detectWrite: async () => "not_detected",
          version: () => "archivo 1.0",
          catalog: async () => ({
            resources: [{ path: ["hoja"], kind: "table" }],
            truncated: false,
          }),
          scan: async () => ({
            columns: [{ name: "id", type: "integer" }],
            rows: (async function* () {
              yield [1];
              yield [2];
            })(),
          }),
          close: async () => {
            calls.push("close");
          },
        };
        return link;
      },
    };
  }

  /** A network that fails if someone asks for it: a local source goes out nowhere. */
  const noNetwork: ConnectorNetwork = {
    endpoint: async () => {
      throw new Error("una fuente local no pide un destino de red");
    },
    fetch: async () => {
      throw new Error("una fuente local no pide la red");
    },
  };
  const context = () => ({ ...createTestContext(), network: noNetwork });
  const CONFIG = { host: "datos-inventados.db", port: 1, user: "nadie", password: "sin-clave-x1" };

  it("la prueba de conexión informa solo los pasos que le aplican, sin pedir la red", async () => {
    const calls: string[] = [];
    const connector: AnyConnector = createPlantillaConnector({ driver: localDriver(calls) });
    const report = await connector.test(CONFIG, context());
    expect(report.ok).toBe(true);
    expect(report.steps.map((step) => `${step.step}:${step.status}`)).toEqual([
      "connect:passed",
      "read:passed",
      "write_check:passed",
    ]);
    expect(report.writeAccess).toBe("not_detected");
    expect(calls).toEqual(["open:datos-inventados.db", "close"]);
  });

  it("abre una sesión y lee, también sin pedir la red", async () => {
    const calls: string[] = [];
    const connector: AnyConnector = createPlantillaConnector({ driver: localDriver(calls) });
    const session = await connector.open(CONFIG, context());
    const cursor = await session.read?.(
      { resource: ["hoja"], options: {}, limits: LIMITS },
      call(),
    );
    if (!cursor) throw new Error("la sesión no trae read");
    expect(await readAll(cursor)).toEqual([[1], [2]]);
    await session.close();
    expect(calls).toEqual(["open:datos-inventados.db", "close"]);
  });

  it("lo que no se puede abrir falla en `connect`, sin lanzar", async () => {
    const { SourceError } = await import("@mixto/connectors");
    const connector: AnyConnector = createPlantillaConnector({
      driver: {
        open: async () => {
          throw new SourceError("configuration", "That file does not exist");
        },
      },
    });
    const report = await connector.test(CONFIG, context());
    expect(report.ok).toBe(false);
    expect(report.steps.map((step) => `${step.step}:${step.status}`)).toEqual(["connect:failed"]);
    expect(report.steps[0]?.error?.errorClass).toBe("configuration");
  });

  it("con un driver de red, la plantilla sigue informando los cinco pasos", async () => {
    const report = await runConformance(plantillaHarness(), { only: ["connection_test"] });
    expect(report.ok).toBe(true);
    const harness = plantillaHarness();
    const source = await harness.start(conformanceFixture());
    const tested = await harness.connector.test(source.config, {
      ...createTestContext(),
      network: source.network,
    });
    expect(tested.steps.map((step) => step.step)).toEqual([
      "resolve",
      "connect",
      "authenticate",
      "read",
      "write_check",
    ]);
    await source.stop();
  });
});

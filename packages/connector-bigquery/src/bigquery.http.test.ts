/**
 * The same connector against the same fake source, but through the real network gateway
 * (`createGuardedNetwork`) and real sockets: the source sits behind a local server. That way it
 * covers what the harness network does not see: the destination check, the headers that go out, the
 * redirects that are not followed and the reading of the body.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { type AnyConnector, sourceErrorClass } from "@mixto/connectors";
import {
  conformanceFixture,
  failedChecks,
  formatReport,
  runConformance,
} from "@mixto/connectors/conformance";
import {
  createGuardedNetwork,
  DEFAULT_NETWORK_POLICY,
  type NetworkPolicy,
} from "@mixto/connectors/network";
import { afterEach, describe, expect, it } from "vitest";
import { createBigQueryConnector } from "./connector";
import { bigQueryHarness } from "./testing";
import type { SimulatedSource } from "./testing/simulated-source";
import type { SimulatedTransport, TransportFactory } from "./testing/simulation";

const servers: Server[] = [];

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Puts the fake source behind a local server, and reaches it through the network gateway. */
function overHttp(policy: NetworkPolicy = DEFAULT_NETWORK_POLICY): TransportFactory {
  return async (source: SimulatedSource): Promise<SimulatedTransport> => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      void (async () => {
        const abort = new AbortController();
        res.on("close", () => abort.abort());
        const body = await bodyOf(req);
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (typeof value === "string") headers.set(name, value);
        }
        const hasBody = req.method !== "GET" && req.method !== "HEAD";
        const response = await source.handle(
          new Request(`http://${req.headers.host}${req.url}`, {
            method: req.method ?? "GET",
            headers,
            signal: abort.signal,
            ...(hasBody ? { body } : {}),
          }),
        );
        const text = await response.text();
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(text);
      })().catch(() => res.destroy());
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    return {
      network: createGuardedNetwork({ policy }),
      apiUrl: origin,
      tokenUrl: `${origin}/token`,
      // Nobody answers on port 1.
      unreachableApiUrl: "http://127.0.0.1:1",
      unreachableTokenUrl: "http://127.0.0.1:1/token",
      stop: () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    };
  };
}

/** A server that notes all that reaches it, with its headers and body. */
async function recordingServer(): Promise<{ origin: string; received: string[] }> {
  const received: string[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void bodyOf(req).then((body) => {
      received.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)} ${body.toString()}`);
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, received };
}

/** A server that answers everything with a redirect that repeats the request at `target`. */
async function redirectingServer(target: string): Promise<string> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void bodyOf(req).then(() => {
      res.writeHead(307, { location: `${target}${req.url ?? "/"}` });
      res.end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return null;
}

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

describe("por la puerta a la red de verdad", () => {
  it("el conector pasa la suite de conformidad por HTTP", async () => {
    const report = await runConformance(bigQueryHarness({ transport: overHttp() }));
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    const skipped = report.checks.filter((check) => check.status === "skipped");
    expect(skipped.map((check) => check.id)).toEqual([
      "read_options",
      "formulas",
      "identifier_names",
    ]);
  }, 180_000);

  it("una dirección de metadatos no se alcanza, ni para la ficha ni para la API", async () => {
    // With the default rule (private networks open): the metadata is always blocked.
    const harness = bigQueryHarness({ transport: overHttp() });
    const source = await harness.start(conformanceFixture());
    const connector: AnyConnector = createBigQueryConnector();
    const context = () => ({
      signal: new AbortController().signal,
      network: source.network,
      log: { debug() {}, info() {}, warn() {}, error() {} },
    });
    try {
      for (const metadata of ["http://169.254.169.254", "http://[fd00:ec2::254]"]) {
        for (const config of [
          { ...source.config, tokenUrl: `${metadata}/token` },
          { ...source.config, apiUrl: metadata },
        ]) {
          const report = await connector.test(config, context());
          expect(report.steps[0]).toMatchObject({ step: "resolve", status: "failed" });
          expect(report.steps[0]?.error?.errorClass).toBe("configuration");
          // It is rejected for being metadata, not for a name that could not be resolved.
          expect(report.steps[0]?.error?.sourceMessage).toContain("cloud metadata address");
        }
        const viaToken = await thrown(() =>
          connector.open({ ...source.config, tokenUrl: `${metadata}/token` }, context()),
        );
        expect(sourceErrorClass(viaToken)).toBe("configuration");
        expect(viaToken).toMatchObject({
          sourceMessage: expect.stringContaining("cloud metadata address"),
        });
        // The token comes from the good address; the API points to the metadata and is not reached.
        const session = await connector.open({ ...source.config, apiUrl: metadata }, context());
        const viaApi = await thrown(async () =>
          session.estimate?.(
            { sql: "SELECT 1", params: [] },
            { signal: new AbortController().signal },
          ),
        );
        expect(sourceErrorClass(viaApi)).toBe("configuration");
        expect(viaApi).toMatchObject({
          sourceMessage: expect.stringContaining("cloud metadata address"),
        });
        await session.close();
      }
    } finally {
      await source.stop();
    }
  });

  it("una redirección no se sigue: ni el pedido firmado ni la ficha llegan a otro servidor", async () => {
    const harness = bigQueryHarness({ transport: overHttp() });
    const source = await harness.start(conformanceFixture());
    const other = await recordingServer();
    const redirector = await redirectingServer(other.origin);
    const connector: AnyConnector = createBigQueryConnector();
    const context = () => ({
      signal: new AbortController().signal,
      network: source.network,
      log: { debug() {}, info() {}, warn() {}, error() {} },
    });
    try {
      // The token is asked of a server that redirects: it fails on connecting, without following
      // it.
      const report = await connector.test(
        { ...source.config, tokenUrl: `${redirector}/token` },
        context(),
      );
      expect(report.ok).toBe(false);
      expect(report.steps.find((step) => step.status === "failed")?.step).toBe("connect");
      // The API redirects: the query fails without following it.
      const session = await connector.open({ ...source.config, apiUrl: redirector }, context());
      const error = await thrown(async () =>
        session.estimate?.(
          { sql: "SELECT 1", params: [] },
          { signal: new AbortController().signal },
        ),
      );
      expect(sourceErrorClass(error)).toBe("configuration");
      await session.close();
      expect(other.received).toEqual([]);
    } finally {
      await source.stop();
    }
  });

  it("un destino que la instalación no permite falla en el paso de resolver", async () => {
    const harness = bigQueryHarness({
      transport: overHttp({ privateNetworks: "deny", blocked: [] }),
    });
    const source = await harness.start(conformanceFixture());
    try {
      const connector: AnyConnector = createBigQueryConnector();
      const report = await connector.test(source.config, {
        signal: new AbortController().signal,
        network: source.network,
        log: { debug() {}, info() {}, warn() {}, error() {} },
      });
      expect(report.ok).toBe(false);
      const failed = report.steps.find((step) => step.status === "failed");
      expect(failed?.step).toBe("resolve");
      expect(failed?.error?.errorClass).toBe("configuration");
    } finally {
      await source.stop();
    }
  });
});

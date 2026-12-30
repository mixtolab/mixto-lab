/**
 * The Postgres connector over an encrypted connection, and against a server that does not answer.
 *
 * The test Postgres has no reason to know how to encrypt, so here a fake server that negotiates
 * encryption as Postgres does is put in front of it and passes the rest as is. The certificate and
 * its key are test ones, made for this file with a made-up name (`base.ejemplo.test`) and the
 * address of the machine itself. They protect nothing.
 *
 * It goes in a separate file because it changes, while it lasts, the authorities the process
 * trusts.
 */
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";
import tls from "node:tls";
import {
  type AnyConnector,
  type ConnectorContext,
  type FieldValues,
  type ResultCursor,
  sourceErrorClass,
} from "@mixto/connectors";
import { type ConformanceSource, conformanceFixture } from "@mixto/connectors/conformance";
import { createTestContext } from "@mixto/connectors/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { postgresHarness } from "./testing";

const TEST_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBtDCCAVmgAwIBAgIUeU3lQVAspSIUuCjO01NOK39rkL4wCgYIKoZIzj0EAwIw
HDEaMBgGA1UEAwwRYmFzZS5lamVtcGxvLnRlc3QwIBcNMjYxMTE4MTYyNTMxWhgP
MjEyNjEwMjUxNjI1MzFaMBwxGjAYBgNVBAMMEWJhc2UuZWplbXBsby50ZXN0MFkw
EwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEzdyxBmbpk1HGRnUA4oX95dLFj20GRMT2
Q3W7ibrRpcMYj/UDXxqWidPtkmHP7tV9h5NMqKgJBi9XNU1qseHX9qN3MHUwHQYD
VR0OBBYEFDDloUkD7hYaZmafdwMLt9/XLr0jMB8GA1UdIwQYMBaAFDDloUkD7hYa
ZmafdwMLt9/XLr0jMCIGA1UdEQQbMBmCEWJhc2UuZWplbXBsby50ZXN0hwR/AAAB
MA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDSQAwRgIhAODP6ryCNFJO4Yw2
P/g4ubTdFtxtNjfjjkKg97Jnfo9nAiEAnT0hG4aYbbdA9zLbP9re/B7VaaNYWBda
OCRNnoaS97Y=
-----END CERTIFICATE-----`;

const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgEzyb5YRt+snL1+eH
38e4fH9cNzMZS4mgD8yBbYAZeB2hRANCAATN3LEGZumTUcZGdQDihf3l0sWPbQZE
xPZDdbuJutGlwxiP9QNfGpaJ0+2SYc/u1X2Hk0yoqAkGL1c1TWqx4df2
-----END PRIVATE KEY-----`;

/** The certificate name. */
const NAME = "base.ejemplo.test";
/** Another name that leads to the same server, and that the certificate does not have. */
const OTHER_NAME = "otra.ejemplo.test";
/** A documentation address: nobody has it, and neither does the certificate. */
const WRITTEN_ADDRESS = "192.0.2.10";
const LOCAL = "127.0.0.1";

/** The request with which a Postgres client asks whether the server encrypts. */
const ENCRYPTION_REQUEST = 80877103;

let connector: AnyConnector;
let source: ConformanceSource;
let front: Server;
let frontPort: number;
let silent: Server;
let silentPort: number;
let trusted: string[];
let serverNames: (string | false | null)[];
const sockets = new Set<Socket>();

function track(socket: Socket): void {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  // A cut from the other side is not an error of the test.
  socket.on("error", () => {});
}

function listen(server: Server): Promise<number> {
  return new Promise((done) => {
    server.listen(0, LOCAL, () => done((server.address() as AddressInfo).port));
  });
}

beforeAll(async () => {
  connector = postgresHarness().connector;
  source = await postgresHarness().start(conformanceFixture());
  const upstream = { host: String(source.config.host), port: Number(source.config.port) };

  // Negotiates encryption and passes the rest, already decrypted, to the test Postgres.
  front = createServer((socket) => {
    track(socket);
    socket.once("data", (first) => {
      if (first.length !== 8 || first.readInt32BE(4) !== ENCRYPTION_REQUEST) {
        socket.destroy();
        return;
      }
      socket.write("S");
      const secure = new tls.TLSSocket(socket, {
        isServer: true,
        secureContext: tls.createSecureContext({ key: TEST_KEY, cert: TEST_CERTIFICATE }),
      });
      secure.on("secure", () => serverNames.push(secure.servername));
      const behind = connect(upstream.port, upstream.host);
      track(behind);
      secure.on("error", () => behind.destroy());
      secure.on("close", () => behind.destroy());
      behind.on("close", () => secure.destroy());
      secure.pipe(behind);
      behind.pipe(secure);
    });
  });
  frontPort = await listen(front);

  // Receives the connection and never answers.
  silent = createServer(track);
  silentPort = await listen(silent);

  trusted = tls.getCACertificates("default");
}, 60_000);

afterAll(async () => {
  tls.setDefaultCACertificates(trusted);
  for (const socket of sockets) socket.destroy();
  await Promise.all(
    [front, silent].map((server) => new Promise<void>((done) => server.close(() => done()))),
  );
  await source?.stop();
});

beforeEach(() => {
  serverNames = [];
  tls.setDefaultCACertificates([...trusted, TEST_CERTIFICATE]);
});

/** A context whose network takes each name or address of the test to the machine itself. */
function contextOf(signal?: AbortSignal): ConnectorContext {
  const base = createTestContext({
    hosts: { [NAME]: LOCAL, [OTHER_NAME]: LOCAL, [LOCAL]: LOCAL, [WRITTEN_ADDRESS]: LOCAL },
  });
  return { signal: signal ?? base.signal, log: base.log, network: base.network };
}

function configOf(overrides: FieldValues): FieldValues {
  return { ...source.config, host: NAME, port: frontPort, sslMode: "verify-full", ...overrides };
}

const stepsOf = (report: Awaited<ReturnType<AnyConnector["test"]>>) =>
  report.steps.map((step) => `${step.step}:${step.status}`);

const failedOf = (report: Awaited<ReturnType<AnyConnector["test"]>>) =>
  report.steps.find((step) => step.status === "failed");

async function readAll(cursor: ResultCursor) {
  const rows: unknown[] = [];
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      rows.push(...batch);
    }
  } finally {
    await cursor.close();
  }
  return rows;
}

async function failure(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error("it was supposed to fail");
}

describe("conexión cifrada", () => {
  it("cifra y verifica: conecta a la dirección revisada y presenta el nombre escrito", async () => {
    const report = await connector.test(configOf({}), contextOf());
    expect(stepsOf(report)).toEqual([
      "resolve:passed",
      "connect:passed",
      "authenticate:passed",
      "read:passed",
      "write_check:passed",
    ]);
    expect(serverNames).toEqual([NAME]);
  });

  it("una sesión cifrada lee, y cortar una consulta también va cifrado", async () => {
    const session = await connector.open(configOf({}), contextOf());
    const { execute } = session;
    if (!execute) throw new Error("the session has no execute");
    const limits = { maxRows: 10, maxBatchRows: 10, timeoutMs: 60_000 };
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("cancelada por la prueba")), 200);
    const started = Date.now();
    const error = await failure(
      execute.call(
        session,
        { sql: "select pg_sleep(30)", params: [], limits },
        { signal: controller.signal },
      ),
    );
    expect((error as Error).message).toBe("cancelada por la prueba");
    expect(Date.now() - started).toBeLessThan(3000);
    const cursor = await execute.call(
      session,
      { sql: "select 7 as siete", params: [], limits },
      { signal: new AbortController().signal },
    );
    expect(await readAll(cursor)).toEqual([[7]]);
    await session.close();
    // The session and the cut: two connections, both encrypted and with the typed name.
    expect(serverNames).toEqual([NAME, NAME]);
  });

  it("el certificado se comprueba contra el nombre escrito: otro nombre no pasa", async () => {
    const report = await connector.test(configOf({ host: OTHER_NAME }), contextOf());
    expect(failedOf(report)?.step).toBe("connect");
    expect(failedOf(report)?.error?.errorClass).toBe("configuration");
    const opened = await failure(connector.open(configOf({ host: OTHER_NAME }), contextOf()));
    expect(sourceErrorClass(opened)).toBe("configuration");
  });

  it("una dirección numérica vale si el certificado la trae", async () => {
    const report = await connector.test(configOf({ host: LOCAL }), contextOf());
    expect(report.ok).toBe(true);
    // A server is not given a numeric address as name.
    expect(serverNames).toEqual([false]);
  });

  it("se comprueba la dirección escrita, no aquella a la que se conecta", async () => {
    // The test network takes the typed address to the machine itself, as a transport would. The
    // certificate brings the machine's address, but not the one typed.
    const report = await connector.test(configOf({ host: WRITTEN_ADDRESS }), contextOf());
    expect(failedOf(report)?.step).toBe("connect");
    expect(failedOf(report)?.error?.errorClass).toBe("configuration");
  });

  it("un certificado de una autoridad desconocida no pasa, salvo que se pida no verificar", async () => {
    tls.setDefaultCACertificates(trusted);
    const strict = await connector.test(configOf({}), contextOf());
    expect(failedOf(strict)?.step).toBe("connect");
    expect(failedOf(strict)?.error?.errorClass).toBe("configuration");
    const loose = await connector.test(configOf({ sslMode: "require" }), contextOf());
    expect(loose.ok).toBe(true);
  });
});

describe("un servidor que recibe la conexión y no contesta", () => {
  const config = () => ({ ...source.config, host: LOCAL, port: silentPort });

  it("cancelar la prueba a medio conectar sale con el motivo, no como un paso que falló", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("prueba cancelada")), 150);
    const started = Date.now();
    const error = await failure(connector.test(config(), contextOf(controller.signal)));
    expect((error as Error).message).toBe("prueba cancelada");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("cancelar la apertura a medio conectar sale con el motivo", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("apertura cancelada")), 150);
    const started = Date.now();
    const error = await failure(connector.open(config(), contextOf(controller.signal)));
    expect((error as Error).message).toBe("apertura cancelada");
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

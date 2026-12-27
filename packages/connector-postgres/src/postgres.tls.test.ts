/**
 * El conector de Postgres por una conexión cifrada, y contra un servidor que no contesta.
 *
 * El Postgres de las pruebas no tiene por qué saber cifrar, así que aquí se le pone delante un
 * servidor de mentira que negocia el cifrado como lo hace Postgres y pasa lo demás tal cual. El
 * certificado y su llave son de prueba, hechos para este archivo con un nombre inventado
 * (`base.ejemplo.test`) y la dirección de la propia máquina. No protegen nada.
 *
 * Va en un archivo aparte porque cambia, mientras dura, las autoridades en que confía el proceso.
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

/** El nombre del certificado. */
const NAME = "base.ejemplo.test";
/** Otro nombre que lleva al mismo servidor, y que el certificado no tiene. */
const OTHER_NAME = "otra.ejemplo.test";
/** Una dirección de documentación: nadie la tiene, y el certificado tampoco. */
const WRITTEN_ADDRESS = "192.0.2.10";
const LOCAL = "127.0.0.1";

/** El pedido con que un cliente de Postgres pregunta si el servidor cifra. */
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
  // Un corte del otro lado no es un error de la prueba.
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

  // Negocia el cifrado y pasa lo demás, ya descifrado, al Postgres de las pruebas.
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

  // Recibe la conexión y no contesta nunca.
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

/** Un contexto cuya red lleva cada nombre o dirección de la prueba a la propia máquina. */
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
    // La sesión y el corte: dos conexiones, las dos cifradas y con el nombre escrito.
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
    // A un servidor no se le indica una dirección numérica como nombre.
    expect(serverNames).toEqual([false]);
  });

  it("se comprueba la dirección escrita, no aquella a la que se conecta", async () => {
    // La red de la prueba lleva la dirección escrita a la propia máquina, como haría un
    // transporte. El certificado trae la dirección de la máquina, pero no la que se escribió.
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

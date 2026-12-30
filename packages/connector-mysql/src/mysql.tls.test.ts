/**
 * The encryption: that the certificate is checked against the name the person typed and before
 * sending the credential.
 *
 * The tests' MariaDB does not have a certificate of ours, so here a fake server that negotiates
 * encryption as MariaDB does is put in front of it and passes the rest as is. The certificate and
 * its key are test ones, made for this file with a made-up name (`base.ejemplo.test`) and the
 * address of the machine itself. They protect nothing.
 *
 * It goes in a separate file because it changes, while it lasts, the authorities the process
 * trusts.
 */
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";
import { duplexPair } from "node:stream";
import tls from "node:tls";
import { type ConnectorContext, sourceErrorClass } from "@mixto/connectors";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createMariadbConnector } from "./connector";
import {
  createTestDatabase,
  type TestConfig,
  type TestDatabase,
  testContext,
} from "./testing/database";

const TEST_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBszCCAVmgAwIBAgIUVQLd9fp+ljV6qjdLDZjMJ/RaWZswCgYIKoZIzj0EAwIw
HDEaMBgGA1UEAwwRYmFzZS5lamVtcGxvLnRlc3QwIBcNMjYxMjI2MjE1NzM3WhgP
MjEyNjEyMDIyMTU3MzdaMBwxGjAYBgNVBAMMEWJhc2UuZWplbXBsby50ZXN0MFkw
EwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE69/3fWQbc6Sg6mZnEub7k4ex8Esxa0g0
J11xJ/TcEhev++NK6BrvZNm1y8mNQOpNeDjHE0PjvZL4hM+iE6C8/aN3MHUwHQYD
VR0OBBYEFFq530/AxPdVcFDIKw+ZxLa7s/T1MB8GA1UdIwQYMBaAFFq530/AxPdV
cFDIKw+ZxLa7s/T1MA8GA1UdEwEB/wQFMAMBAf8wIgYDVR0RBBswGYIRYmFzZS5l
amVtcGxvLnRlc3SHBH8AAAEwCgYIKoZIzj0EAwIDSAAwRQIgcqKU7o/677Jn68Rt
liR1bTOdHuqcogvNWDTAydG3ZuQCIQDo6iME1LidrH9U1Vg4nE5ftcuaqD7vgT78
N7EuL9zr7Q==
-----END CERTIFICATE-----`;

const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgepi7fPMcb2TfIhKJ
VziPaMBUe+jQ/Yzptv9FWEfTsDKhRANCAATr3/d9ZBtzpKDqZmcS5vuTh7HwSzFr
SDQnXXEn9NwSF6/740roGu9k2bXLyY1A6k14OMcTQ+O9kviEz6IToLz9
-----END PRIVATE KEY-----`;

/** The certificate name. */
const NAME = "base.ejemplo.test";
/** Another name that leads to the same server, and that the certificate does not have. */
const OTHER_NAME = "otra.ejemplo.test";
/** A documentation address: nobody has it, and neither does the certificate. */
const OTHER_ADDRESS = "192.0.2.10";
const LOCAL = "127.0.0.1";

/** The protocol flag that says "we encrypt", and what the packet that asks for it measures. */
const CLIENT_SSL = 0x0800;
const SSL_REQUEST_LENGTH = 36;

const sockets = new Set<Socket>();
let serverNames: (string | false | null)[];
/** How many times the response with the credential reached the server. */
let credentials: number;

function track(socket: Socket): void {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  // A cut from the other side is not an error of the test.
  socket.on("error", () => {});
}

/** Splits what arrives into protocol packets (3 bytes of length and one of order). */
function packets(socket: Socket, onPacket: (packet: Buffer) => boolean): () => Buffer {
  let pending = Buffer.alloc(0);
  const read = (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const length = pending.readUIntLE(0, 3) + 4;
      if (pending.length < length) return;
      const packet = Buffer.from(pending.subarray(0, length));
      pending = pending.subarray(length);
      if (!onPacket(packet)) {
        socket.off("data", read);
        return;
      }
    }
  };
  socket.on("data", read);
  return () => pending;
}

/**
 * The fake server. It passes MariaDB's greeting, encrypts with the test certificate when the client
 * asks for it, and forwards the rest unencrypted, correcting the order number of the authentication
 * packets (the encryption request used up one the MariaDB did not see).
 */
function front(backendHost: string, backendPort: number): Server {
  return createServer((client) => {
    track(client);
    const backend = connect(backendPort, backendHost);
    track(backend);
    client.on("close", () => backend.destroy());
    backend.on("close", () => client.destroy());

    let secure: tls.TLSSocket | undefined;
    let authenticating = true;
    const toClient = () => secure ?? client;

    const fromBackend = (packet: Buffer): boolean => {
      if (secure && authenticating) {
        packet.writeUInt8(packet.readUInt8(3) + 1, 3);
        const kind = packet.readUInt8(4);
        if (kind === 0x00 || kind === 0xff) authenticating = false;
      }
      toClient().write(packet);
      return true;
    };
    packets(backend, fromBackend);

    client.once("data", (first: Buffer) => {
      // Without encryption requested (the `require` test against a server that does not encrypt
      // does not get here).
      if ((first.readUInt16LE(4) & CLIENT_SSL) === 0) {
        backend.write(first);
        client.pipe(backend);
        return;
      }
      // The encryption request is 32 bytes and its header, and the library sends the start of the
      // encryption stuck to it. Whoever encrypts reads from a pair of streams, to which what was
      // left over and what keeps arriving is passed.
      const [near, far] = duplexPair();
      if (first.length > SSL_REQUEST_LENGTH) far.write(first.subarray(SSL_REQUEST_LENGTH));
      client.pipe(far);
      far.pipe(client);
      secure = new tls.TLSSocket(near, { isServer: true, cert: TEST_CERTIFICATE, key: TEST_KEY });
      track(secure);
      const socket = secure;
      socket.on("secure", () => serverNames.push(socket.servername));
      let handshake = true;
      packets(socket, (packet) => {
        if (authenticating) packet.writeUInt8(packet.readUInt8(3) - 1, 3);
        if (handshake) {
          handshake = false;
          credentials += 1;
          // The MariaDB does not encrypt: it should not expect encryption.
          packet.writeUInt16LE(packet.readUInt16LE(4) & ~CLIENT_SSL, 4);
        }
        backend.write(packet);
        return true;
      });
    });
  });
}

function listen(server: Server): Promise<number> {
  return new Promise((done) => {
    server.listen(0, LOCAL, () => done((server.address() as AddressInfo).port));
  });
}

serviceSuite("mariadb", ["TEST_MARIADB_URL"], "cifrado de la conexión", () => {
  const connector = createMariadbConnector();
  let db: TestDatabase;
  let server: Server;
  let port: number;
  let trusted: string[];

  /** Takes any typed name to the fake server, as its resolution would. */
  const context = (): ConnectorContext => ({
    ...testContext(),
    network: {
      endpoint: async (target) => ({ host: LOCAL, port: target.port, serverName: target.host }),
      fetch: () => Promise.reject(new Error("not used")),
    },
  });
  const config = (host: string, sslMode: TestConfig["sslMode"]): TestConfig => ({
    ...db.reader,
    host,
    port,
    sslMode,
  });
  const run = async (host: string, sslMode: TestConfig["sslMode"]) => {
    const session = await connector.open(config(host, sslMode), context());
    try {
      const cursor = await session.execute?.(
        {
          sql: "SELECT 1",
          params: [],
          limits: { maxRows: 1, maxBatchRows: 1, timeoutMs: 10_000 },
        },
        { signal: new AbortController().signal },
      );
      const rows = await cursor?.next();
      await cursor?.close();
      return rows;
    } finally {
      await session.close();
    }
  };
  const failureOf = (host: string, sslMode: TestConfig["sslMode"]) =>
    run(host, sslMode).then(() => "no error", sourceErrorClass);

  beforeAll(async () => {
    db = await createTestDatabase("TEST_MARIADB_URL");
    const backend = db.reader;
    server = front(String(backend.host), Number(backend.port));
    port = await listen(server);
    trusted = tls.getCACertificates("default");
    tls.setDefaultCACertificates([...trusted, TEST_CERTIFICATE]);
  });

  beforeEach(() => {
    serverNames = [];
    credentials = 0;
  });

  afterAll(async () => {
    if (trusted) tls.setDefaultCACertificates(trusted);
    for (const socket of sockets) socket.destroy();
    server?.close();
    await db?.drop();
  });

  it("con el nombre del certificado entra, y anuncia ese nombre", async () => {
    expect(await run(NAME, "verify-full")).toEqual([[1]]);
    expect(serverNames).toContain(NAME);
  });

  it("con la dirección que está en el certificado entra", async () => {
    expect(await run(LOCAL, "verify-full")).toEqual([[1]]);
  });

  it.each([OTHER_NAME, OTHER_ADDRESS, "localhost"])(
    "rechaza %s, que no está en el certificado, sin mandar la credencial",
    async (host) => {
      expect(await failureOf(host, "verify-full")).toBe("configuration");
      expect(credentials).toBe(0);
    },
  );

  it("rechaza un certificado en el que no confía, sin mandar la credencial", async () => {
    tls.setDefaultCACertificates(trusted);
    try {
      expect(await failureOf(NAME, "verify-full")).toBe("configuration");
      expect(credentials).toBe(0);
    } finally {
      tls.setDefaultCACertificates([...trusted, TEST_CERTIFICATE]);
    }
  });

  it("sin verificar, cifra y entra con cualquier nombre", async () => {
    expect(await run(OTHER_NAME, "require")).toEqual([[1]]);
    expect(serverNames).toContain(OTHER_NAME);
  });
});

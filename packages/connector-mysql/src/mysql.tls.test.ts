/**
 * El cifrado: que el certificado se compruebe contra el nombre que escribió la persona y antes de
 * mandar la credencial.
 *
 * El MariaDB de las pruebas no tiene un certificado nuestro, así que aquí se le pone delante un
 * servidor de mentira que negocia el cifrado como lo hace MariaDB y pasa lo demás tal cual. El
 * certificado y su llave son de prueba, hechos para este archivo con un nombre inventado
 * (`base.ejemplo.test`) y la dirección de la propia máquina. No protegen nada.
 *
 * Va en un archivo aparte porque cambia, mientras dura, las autoridades en que confía el proceso.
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

/** El nombre del certificado. */
const NAME = "base.ejemplo.test";
/** Otro nombre que lleva al mismo servidor, y que el certificado no tiene. */
const OTHER_NAME = "otra.ejemplo.test";
/** Una dirección de documentación: nadie la tiene, y el certificado tampoco. */
const OTHER_ADDRESS = "192.0.2.10";
const LOCAL = "127.0.0.1";

/** La marca del protocolo que dice «ciframos», y lo que mide el paquete que lo pide. */
const CLIENT_SSL = 0x0800;
const SSL_REQUEST_LENGTH = 36;

const sockets = new Set<Socket>();
let serverNames: (string | false | null)[];
/** Cuántas veces llegó al servidor la respuesta con la credencial. */
let credentials: number;

function track(socket: Socket): void {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  // Un corte del otro lado no es un error de la prueba.
  socket.on("error", () => {});
}

/** Parte lo que llega en paquetes del protocolo (3 bytes de largo y uno de orden). */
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
 * El servidor de mentira. Pasa el saludo del MariaDB, cifra con el certificado de la prueba cuando
 * el cliente lo pide, y le reenvía el resto sin cifrar, corrigiendo el número de orden de los
 * paquetes de la autenticación (el pedido de cifrado gastó uno que el MariaDB no vio).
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
      // Sin cifrado pedido (la prueba de `require` contra un servidor que no cifra no llega aquí).
      if ((first.readUInt16LE(4) & CLIENT_SSL) === 0) {
        backend.write(first);
        client.pipe(backend);
        return;
      }
      // El pedido de cifrado son 32 bytes y su encabezado, y la librería manda pegado el comienzo
      // del cifrado. Quien cifra lee de un par de flujos, al que se le pasa lo que sobró y lo que
      // siga llegando.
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
          // El MariaDB no cifra: que no espere cifrado.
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

  /** Lleva cualquier nombre escrito al servidor de mentira, como haría su resolución. */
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

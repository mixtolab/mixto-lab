/**
 * The encryption: that the certificate is checked against the name the person typed and before
 * sending the credential.
 *
 * The tests' MongoDB does not encrypt, so here a server that encrypts with a test certificate is put
 * in front of it and passes the rest to it as is. The certificate and its key were made for this
 * file, with a made-up name (`base.ejemplo.test`) and the address of the machine itself. They
 * protect nothing.
 *
 * It goes in a separate file because it changes, while it lasts, the authorities the process trusts.
 */
import { type AddressInfo, connect, type Socket } from "node:net";
import tls from "node:tls";
import { type ConnectorContext, SourceError } from "@mixto/connectors";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { SslMode } from "./manifest";
import {
  createMongodbTestDatabase,
  MONGODB_URL_VARIABLE,
  readAll,
  type TestDatabase,
  testContext,
} from "./testing";

const TEST_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBszCCAVmgAwIBAgIUMrRsCuoL097wWoCOljXMu8fZjjQwCgYIKoZIzj0EAwIw
HDEaMBgGA1UEAwwRYmFzZS5lamVtcGxvLnRlc3QwIBcNMjYxMjI4MTQwNDEzWhgP
MjEyNjEyMDQxNDA0MTNaMBwxGjAYBgNVBAMMEWJhc2UuZWplbXBsby50ZXN0MFkw
EwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEJRGpEwLdHyPTKL4BAnQJ7zPALNE4yzwb
BKwlDexl5/3ucvBr17ugKuSC6+Nxq2JGjTPoyTWRLRIaab8dHPsTN6N3MHUwHQYD
VR0OBBYEFGPQk8Bgk0xO6kjjYCH0EFbRl0tLMB8GA1UdIwQYMBaAFGPQk8Bgk0xO
6kjjYCH0EFbRl0tLMA8GA1UdEwEB/wQFMAMBAf8wIgYDVR0RBBswGYIRYmFzZS5l
amVtcGxvLnRlc3SHBH8AAAEwCgYIKoZIzj0EAwIDSAAwRQIhAJxMcax2P1V+W7d1
OBYJeNSWyBXbyXSKVaDwaSILHFz4AiB3NPwbxp+Xsyv0yScYWwiFfObGmx6OrgAR
xDRFIzKUfg==
-----END CERTIFICATE-----`;

const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgmm9WRRamJVYisAGv
aeGtBlI3IXQs1OU+fmlVoa1ivcqhRANCAAQlEakTAt0fI9MovgECdAnvM8As0TjL
PBsErCUN7GXn/e5y8GvXu6Aq5ILr43GrYkaNM+jJNZEtEhppvx0c+xM3
-----END PRIVATE KEY-----`;

/** The certificate name. */
const NAME = "base.ejemplo.test";
/** Another name that leads to the same server, and that the certificate does not have. */
const OTHER_NAME = "otra.ejemplo.test";
/** A documentation address: nobody has it, and neither does the certificate. */
const OTHER_ADDRESS = "192.0.2.10";
const LOCAL = "127.0.0.1";

serviceSuite("mongodb", [MONGODB_URL_VARIABLE], "cifrado de la conexión", () => {
  const sockets = new Set<Socket>();
  let serverNames: (string | false | null)[];
  /** How much arrived already decrypted: with a rejected certificate nothing can arrive. */
  let received: number;
  let db: TestDatabase;
  let server: tls.Server;
  let trusted: string[];

  /** Takes any typed name to the server that encrypts, as its resolution would. */
  const context = (): ConnectorContext => ({
    ...testContext(),
    network: {
      endpoint: async (target) => ({ host: LOCAL, port: target.port, serverName: target.host }),
      fetch: () => Promise.reject(new Error("not used")),
    },
  });
  const run = async (host: string, sslMode: SslMode) => {
    const { port } = server.address() as AddressInfo;
    const config = { ...db.reader, servers: `${host}:${port}`, sslMode };
    return (await readAll(config, { options: { collection: "saludos" } }, context())).records;
  };
  const failureOf = (host: string, sslMode: SslMode) =>
    run(host, sslMode).then(
      () => "no error",
      (error: unknown) => (error instanceof SourceError ? error.errorClass : error),
    );
  const greeting = [{ _id: "1", texto: "hola" }];

  function track(socket: Socket): void {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    // A cut from the other side is not an error of the test.
    socket.on("error", () => {});
  }

  beforeAll(async () => {
    db = await createMongodbTestDatabase();
    await db.admin.collection<{ _id: string }>("saludos").insertMany(greeting);
    server = tls.createServer({ cert: TEST_CERTIFICATE, key: TEST_KEY }, (client) => {
      const backend = connect(db.port, db.host);
      track(client);
      track(backend);
      serverNames.push(client.servername);
      client.on("data", (chunk: Buffer) => {
        received += chunk.length;
      });
      client.pipe(backend).pipe(client);
      client.on("close", () => backend.destroy());
      backend.on("close", () => client.destroy());
    });
    // A client that rejects the certificate cuts halfway through the handshake.
    server.on("tlsClientError", () => {});
    await new Promise<void>((done) => server.listen(0, LOCAL, done));
    trusted = tls.getCACertificates("default");
    tls.setDefaultCACertificates([...trusted, TEST_CERTIFICATE]);
  });

  beforeEach(async () => {
    // What the previous test managed to send on saying goodbye does not belong to this one.
    await Promise.all(
      [...sockets].map((socket) => new Promise((closed) => socket.once("close", closed))),
    );
    serverNames = [];
    received = 0;
  });

  afterAll(async () => {
    if (trusted) tls.setDefaultCACertificates(trusted);
    for (const socket of sockets) socket.destroy();
    server?.close();
    await db?.drop();
  });

  it("con el nombre del certificado entra, y anuncia ese nombre", async () => {
    expect(await run(NAME, "verify-full")).toEqual(greeting);
    expect(new Set(serverNames)).toEqual(new Set([NAME]));
  });

  it("con la dirección que está en el certificado entra", async () => {
    expect(await run(LOCAL, "verify-full")).toEqual(greeting);
  });

  it.each([OTHER_NAME, OTHER_ADDRESS, "localhost"])(
    "rechaza %s, que no está en el certificado, sin mandar nada",
    async (host) => {
      expect(await failureOf(host, "verify-full")).toBe("configuration");
      expect(received).toBe(0);
    },
  );

  it("rechaza un certificado en el que no confía, sin mandar nada", async () => {
    tls.setDefaultCACertificates(trusted);
    try {
      expect(await failureOf(NAME, "verify-full")).toBe("configuration");
      expect(received).toBe(0);
    } finally {
      tls.setDefaultCACertificates([...trusted, TEST_CERTIFICATE]);
    }
  });

  it("sin verificar, cifra y entra con cualquier nombre", async () => {
    expect(await run(OTHER_NAME, "require")).toEqual(greeting);
    expect(new Set(serverNames)).toEqual(new Set([OTHER_NAME]));
  });
});

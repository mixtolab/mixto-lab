/**
 * El cifrado: que el certificado se compruebe contra el nombre que escribió la persona y antes de
 * mandar la credencial.
 *
 * El MongoDB de las pruebas no cifra, así que aquí se le pone delante un servidor que cifra con un
 * certificado de prueba y le pasa lo demás tal cual. El certificado y su llave se hicieron para este
 * archivo, con un nombre inventado (`base.ejemplo.test`) y la dirección de la propia máquina. No
 * protegen nada.
 *
 * Va en un archivo aparte porque cambia, mientras dura, las autoridades en que confía el proceso.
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

/** El nombre del certificado. */
const NAME = "base.ejemplo.test";
/** Otro nombre que lleva al mismo servidor, y que el certificado no tiene. */
const OTHER_NAME = "otra.ejemplo.test";
/** Una dirección de documentación: nadie la tiene, y el certificado tampoco. */
const OTHER_ADDRESS = "192.0.2.10";
const LOCAL = "127.0.0.1";

serviceSuite("mongodb", [MONGODB_URL_VARIABLE], "cifrado de la conexión", () => {
  const sockets = new Set<Socket>();
  let serverNames: (string | false | null)[];
  /** Cuánto llegó ya descifrado: con un certificado rechazado no puede llegar nada. */
  let received: number;
  let db: TestDatabase;
  let server: tls.Server;
  let trusted: string[];

  /** Lleva cualquier nombre escrito al servidor que cifra, como haría su resolución. */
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
    // Un corte del otro lado no es un error de la prueba.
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
    // Un cliente que rechaza el certificado corta a medio saludo.
    server.on("tlsClientError", () => {});
    await new Promise<void>((done) => server.listen(0, LOCAL, done));
    trusted = tls.getCACertificates("default");
    tls.setDefaultCACertificates([...trusted, TEST_CERTIFICATE]);
  });

  beforeEach(async () => {
    // Lo que la prueba anterior alcanzó a mandar al despedirse no es de esta.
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

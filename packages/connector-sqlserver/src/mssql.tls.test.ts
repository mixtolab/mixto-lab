/**
 * The encryption: that with `verify-full` the certificate is checked against the name the person
 * typed and before sending the credential.
 *
 * The tests' SQL Server signs itself a certificate on startup, with the name
 * `SSL_Self_Signed_Fallback`. The test reads it from a connection and adds it to the authorities
 * the process trusts, so it goes in a separate file.
 */
import tls from "node:tls";
import { type ConnectorContext, type ConnectorSession, sourceErrorClass } from "@mixto/connectors";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { dispose } from "./connection";
import { createSqlServerConnector } from "./connector";
import { adminServer, connectAdmin, testContext } from "./testing/admin";
import { createTestDatabase, type TestConfig, type TestDatabase } from "./testing/database";

/** The name the test server's certificate brings. */
const NAME = "SSL_Self_Signed_Fallback";
/** Another name that leads to the same server, and that the certificate does not have. */
const OTHER_NAME = "otra.ejemplo.test";

/** The certificate with which the server encrypts, in the format Node understands. */
async function serverCertificate(): Promise<string> {
  const connection = await connectAdmin(adminServer("TEST_SQLSERVER_URL"));
  try {
    // The driver does not offer it: it is read from its encryption layer. If it changes, this fails
    // in plain sight.
    const socket = connection.messageIo.securePair?.cleartext;
    if (!socket) throw new Error("the connection is not encrypted");
    const { raw } = socket.getPeerCertificate();
    return `-----BEGIN CERTIFICATE-----\n${raw.toString("base64")}\n-----END CERTIFICATE-----`;
  } finally {
    dispose(connection);
  }
}

serviceSuite("sqlserver", ["TEST_SQLSERVER_URL"], "cifrado de la conexión", () => {
  const connector = createSqlServerConnector();
  let db: TestDatabase;
  let reader: TestConfig;
  let certificate: string;
  const trusted = tls.getCACertificates("default");
  const open: ConnectorSession[] = [];

  /** Takes any typed name to the test server, as its resolution would. */
  const context = (): ConnectorContext => ({
    ...testContext(),
    network: {
      endpoint: async (target) => ({
        host: adminServer("TEST_SQLSERVER_URL").host,
        port: target.port,
        serverName: target.host,
      }),
      fetch: () => Promise.reject(new Error("not used")),
    },
  });

  const connect = async (changes: Partial<TestConfig>): Promise<ConnectorSession> => {
    const session = await connector.open({ ...reader, ...changes }, context());
    open.push(session);
    return session;
  };
  const failureOf = (changes: Partial<TestConfig>) =>
    connect(changes).then(() => "no error", sourceErrorClass);

  /** What the server says of the test account's open connections. */
  const encryption = async () =>
    (
      await db.server(
        `SELECT c.encrypt_option FROM sys.dm_exec_connections c
         JOIN sys.dm_exec_sessions s ON s.session_id = c.session_id
         WHERE s.login_name = N'${reader.user}'`,
      )
    ).map((row) => row[0]);

  beforeAll(async () => {
    certificate = await serverCertificate();
    db = await createTestDatabase();
    await db.sql("CREATE TABLE t (id int)");
    reader = await db.account((user) => [`ALTER ROLE db_datareader ADD MEMBER ${user}`]);
  });

  afterEach(async () => {
    tls.setDefaultCACertificates(trusted);
    await Promise.all(open.splice(0).map((session) => session.close()));
  });

  afterAll(async () => {
    await db?.drop();
  });

  it("rechaza un certificado en que no se confía, antes de mandar la credencial", async () => {
    // With the wrong password: if it had sent it, the error would be a credential one.
    const config = { host: NAME, sslMode: "verify-full", password: "Otra-clave-91" } as const;
    expect(await failureOf(config)).toBe("configuration");
  });

  it("acepta el certificado de confianza que trae el nombre escrito", async () => {
    tls.setDefaultCACertificates([...trusted, certificate]);
    await connect({ host: NAME, sslMode: "verify-full" });
    expect(await encryption()).toEqual(["TRUE"]);
  });

  it("rechaza el certificado de confianza que no trae el nombre escrito", async () => {
    tls.setDefaultCACertificates([...trusted, certificate]);
    const config = { host: OTHER_NAME, sslMode: "verify-full", password: "Otra-clave-91" } as const;
    expect(await failureOf(config)).toBe("configuration");
  });

  it.each([
    ["require", "TRUE"],
    ["disable", "FALSE"],
  ] as const)("con %s, el servidor dice que cifra: %s", async (sslMode, encrypted) => {
    await connect({ sslMode });
    expect(await encryption()).toEqual([encrypted]);
  });
});

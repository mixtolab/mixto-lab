/**
 * El cifrado: que con `verify-full` el certificado se compruebe contra el nombre que escribió la
 * persona y antes de mandar la credencial.
 *
 * El SQL Server de las pruebas se firma un certificado al arrancar, con el nombre
 * `SSL_Self_Signed_Fallback`. La prueba lo lee de una conexión y lo suma a las autoridades en que
 * confía el proceso, así que va en un archivo aparte.
 */
import tls from "node:tls";
import { type ConnectorContext, type ConnectorSession, sourceErrorClass } from "@mixto/connectors";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { dispose } from "./connection";
import { createSqlServerConnector } from "./connector";
import { adminServer, connectAdmin, testContext } from "./testing/admin";
import { createTestDatabase, type TestConfig, type TestDatabase } from "./testing/database";

/** El nombre que trae el certificado del servidor de prueba. */
const NAME = "SSL_Self_Signed_Fallback";
/** Otro nombre que lleva al mismo servidor, y que el certificado no tiene. */
const OTHER_NAME = "otra.ejemplo.test";

/** El certificado con que el servidor cifra, en el formato que entiende Node. */
async function serverCertificate(): Promise<string> {
  const connection = await connectAdmin(adminServer("TEST_SQLSERVER_URL"));
  try {
    // El controlador no lo ofrece: se lee de su capa de cifrado. Si cambia, esto falla a la vista.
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

  /** Lleva cualquier nombre escrito al servidor de prueba, como haría su resolución. */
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

  /** Lo que el servidor dice de las conexiones abiertas de la cuenta de prueba. */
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
    // Con la contraseña mala: si la hubiera mandado, el error sería de la credencial.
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

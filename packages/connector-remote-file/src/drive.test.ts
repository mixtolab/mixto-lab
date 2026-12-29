/**
 * The cloud folder against its simulated source, with made-up data. What is tested are the two
 * limits the team fixed (22-Nov-2026, ADR 0108), with the smallest permission:
 * - The service account sees only what is shared with it.
 * - The connection fixes the folder and reads only what is directly in it. Also: that it is never
 *   written
 *   or another permission than read is asked, that the key and the token do not come out, and what the connection test says of each account.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  type AnyConnector,
  type ConnectorContext,
  type ConnectorNetwork,
  type ConnectorSession,
  type ExecutionLimits,
  type FieldValues,
  type ResultCursor,
  type Row,
  type TestReport,
  toSourceErrorData,
} from "@mixto/connectors";
import {
  createGuardedNetwork,
  DEFAULT_NETWORK_POLICY,
  networkPolicyFrom,
} from "@mixto/connectors/network";
import { createTestContext } from "@mixto/connectors/testing";
import { toPublicError } from "@mixto/core";
import { workbookBytes } from "@mixto/source-kit/testing/workbook";
import { afterEach, describe, expect, it } from "vitest";
import { createRemoteFileConnector } from "./connector";
import { REMOTE_FILE_MANIFEST } from "./manifest";
import { DRIVE_FIELDS, DRIVE_ID, MAX_WRITE_CHECK_FILES } from "./providers/drive";
import {
  DRIVE_READ_ONLY_SCOPE,
  driveConfig,
  type SimDriveAccount,
  type SimDriveFile,
  type SimulatedDrive,
  startSimulatedDrive,
} from "./testing";

const WIDE: ExecutionLimits = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 60_000 };
const connector: AnyConnector = createRemoteFileConnector();
const CSV = "id,nombre,monto\n1,Ana,10.5\n2,Beto,20\n";
const CSV_ROWS: Row[] = [
  [1, "Ana", "10.5"],
  [2, "Beto", "20"],
];

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close().catch(() => undefined);
});

function context(
  logs = createTestContext(),
  network: ConnectorNetwork = createGuardedNetwork({
    policy: DEFAULT_NETWORK_POLICY,
    timeoutMs: 5_000,
  }),
): ConnectorContext {
  return { signal: logs.signal, network, log: logs.log };
}

/** A server on this machine on a port asked from the system, closed with the test. */
async function listening(
  handle: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<string> {
  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

/**
 * A destination that counts what reaches it (and would answer like a provider, with a token), and a
 * server that redirects everything there: if the connector followed the redirect, the destination
 * would see it.
 */
async function trapAndJump() {
  const trap = { hits: 0 };
  const trapUrl = await listening((request, response) => {
    request.resume();
    trap.hits += 1;
    response
      .writeHead(200, { "content-type": "application/json" })
      .end('{"access_token":"ficha-del-destino","expires_in":3600,"files":[]}');
  });
  const jumpUrl = await listening((request, response) => {
    request.resume();
    response.writeHead(307, { location: `${trapUrl}${request.url ?? "/"}` }).end();
  });
  return { trap, trapUrl, jumpUrl };
}

async function openWith(config: FieldValues): Promise<ConnectorSession> {
  const session = await connector.open(config, context());
  closers.push(() => session.close());
  return session;
}

async function readAll(session: ConnectorSession, options: FieldValues) {
  const read = session.read;
  if (!read) throw new Error("the session has no read method");
  const cursor: ResultCursor = await read.call(
    session,
    { options, limits: WIDE },
    { signal: new AbortController().signal },
  );
  const rows: Row[] = [];
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      rows.push(...batch);
    }
  } finally {
    await cursor.close();
  }
  return { columns: cursor.columns, rows };
}

async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("it did not fail");
}

function seen(error: unknown): { errorClass: string | undefined; message: string; text: string } {
  const data = toSourceErrorData(error);
  const message = error instanceof Error ? error.message : String(error);
  return {
    errorClass: data?.errorClass,
    message,
    text: `${message}\n${JSON.stringify(data)}\n${JSON.stringify(toPublicError(error))}`,
  };
}

const stepsOf = (report: TestReport) => report.steps.map((step) => `${step.step}:${step.status}`);

interface Rig {
  readonly drive: SimulatedDrive;
  readonly folder: SimDriveFile;
  readonly reader: SimDriveAccount;
  readonly config: FieldValues;
}

/** A folder shared with a reader account, with a sales file. */
async function rig(): Promise<Rig> {
  const drive = await startSimulatedDrive();
  closers.push(() => drive.close());
  const folder = drive.addFolder("Ventas");
  drive.addFile(folder.id, "ventas.csv", CSV);
  const reader = drive.addAccount("lectora");
  drive.share(folder, reader, "reader");
  return {
    drive,
    folder,
    reader,
    config: { ...driveConfig(drive, folder, reader), testFile: "ventas.csv" },
  };
}

const downloadsOf = (drive: SimulatedDrive, file: SimDriveFile) =>
  drive.stats.downloads.get(file.id) ?? 0;

describe("la carpeta en la nube", () => {
  it("lee un archivo de la carpeta, y la prueba de conexión pasa por todos sus pasos", async () => {
    const { config } = await rig();
    const report = await connector.test(config, context());
    expect(stepsOf(report)).toEqual([
      "resolve:passed",
      "connect:passed",
      "authenticate:passed",
      "read:passed",
      "write_check:passed",
    ]);
    expect(report.writeAccess).toBe("not_detected");
    const session = await openWith(config);
    expect((await readAll(session, { file: "ventas.csv" })).rows).toEqual(CSV_ROWS);
  });

  it("lee también un libro de Excel, y un nombre con comillas", async () => {
    const { drive, folder, config } = await rig();
    drive.addFile(
      folder.id,
      "marzo 'final'.xlsx",
      workbookBytes([
        {
          name: "Hoja1",
          rows: [
            ["id", "region"],
            [1, "norte"],
          ],
        },
      ]),
      { mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    );
    const session = await openWith(config);
    expect((await readAll(session, { file: "marzo 'final'.xlsx" })).rows).toEqual([[1, "norte"]]);
  });

  it("la ayuda le dice a la persona que comparta solo esa carpeta, como lectora", () => {
    const credentials = DRIVE_FIELDS.find((field) => field.key === "credentials");
    expect(credentials?.help.es).toContain("solo la carpeta");
    expect(credentials?.help.es).toContain("como lectora");
    expect(credentials?.help.en).toContain("only the folder");
    const provider = REMOTE_FILE_MANIFEST.config.fields.find((field) => field.key === "provider");
    expect(provider?.kind === "select" && provider.options.map((option) => option.value)).toContain(
      DRIVE_ID,
    );
  });
});

describe("primer límite: la cuenta ve solo lo que se le comparte", () => {
  it("una carpeta que no se le compartió falla al probar y al leer, como falta de permiso", async () => {
    const { drive, folder } = await rig();
    const outsider = drive.addAccount("ajena");
    const config = { ...driveConfig(drive, folder, outsider), testFile: "ventas.csv" };
    const report = await connector.test(config, context());
    expect(stepsOf(report).slice(0, 4)).toEqual([
      "resolve:passed",
      "connect:passed",
      "authenticate:passed",
      "read:failed",
    ]);
    const read = report.steps.find((step) => step.step === "read");
    expect(read?.error?.errorClass).toBe("permission");
    expect(JSON.stringify(read)).toContain("share it with the service account, as a reader");
    const session = await openWith(config);
    const error = await rejection(() => readAll(session, { file: "ventas.csv" }));
    expect(seen(error).errorClass).toBe("permission");
    expect(drive.stats.downloads.size).toBe(0);
  });

  it("un archivo de otra carpeta no se encuentra, aunque se llame igual y la cuenta lo vea", async () => {
    const { drive, reader, config } = await rig();
    const other = drive.addFolder("Privada");
    const secret = drive.addFile(other.id, "secreto.csv", "id\n99\n");
    // Not even shared directly with the account: it is not in the connection's folder.
    drive.share(secret, reader, "reader");
    const twin = drive.addFile(other.id, "ventas.csv", "id\n98\n");
    drive.share(twin, reader, "reader");
    const session = await openWith(config);
    const error = await rejection(() => readAll(session, { file: "secreto.csv" }));
    expect(seen(error)).toMatchObject({
      errorClass: "configuration",
      message: "The file is not in the folder",
    });
    expect((await readAll(session, { file: "ventas.csv" })).rows).toEqual(CSV_ROWS);
    expect(downloadsOf(drive, secret)).toBe(0);
    expect(downloadsOf(drive, twin)).toBe(0);
  });

  it("una carpeta de otra persona, que la cuenta no ve, no se puede elegir", async () => {
    const { drive, reader } = await rig();
    const hidden = drive.addFolder("Ajena");
    drive.addFile(hidden.id, "ventas.csv", "id\n1\n");
    const config = { ...driveConfig(drive, hidden, reader), testFile: "ventas.csv" };
    const report = await connector.test(config, context());
    expect(report.steps.find((step) => step.step === "read")?.error?.errorClass).toBe("permission");
    expect(drive.stats.downloads.size).toBe(0);
  });
});

// Review of task 22: what the connection accepts as a folder.
describe("la carpeta de la conexión", () => {
  it("un identificador que no lo es no llega al proveedor", async () => {
    const { drive, config } = await rig();
    const before = drive.stats.requests.length;
    for (const folder of [
      "corta",
      "con espacios adentro",
      "a'or'1'='1'or'x",
      "../otra-carpeta-x",
      "a/b/c/d/e/f/g",
    ]) {
      const report = await connector.test({ ...config, folder }, context());
      expect(stepsOf(report), folder).toEqual(["resolve:failed"]);
      expect(report.steps[0]?.error?.message).toBe("The identifier of the folder is not valid");
    }
    expect(drive.stats.requests.length).toBe(before);
  });

  it("el identificador de un archivo no sirve como carpeta", async () => {
    const { drive, folder, reader, config } = await rig();
    const file = drive.addFile(folder.id, "suelto.csv", CSV);
    const report = await connector.test(
      { ...driveConfig(drive, file, reader), testFile: "ventas.csv" },
      context(),
    );
    const failed = report.steps.at(-1);
    expect(failed).toMatchObject({ step: "read", status: "failed" });
    expect(failed?.error?.message).toBe("That identifier is not of a folder");
    expect(config.folder).toBe(folder.id);
    expect(drive.stats.downloads.size).toBe(0);
  });
});

describe("segundo límite: solo lo que está directamente en la carpeta", () => {
  it("un nombre con carpetas no llega al proveedor", async () => {
    const { drive, folder, config } = await rig();
    const sub = drive.addFolder("2031", folder.id);
    drive.addFile(sub.id, "ventas.csv", "id\n7\n");
    const session = await openWith(config);
    const before = drive.stats.requests.length;
    for (const file of ["2031/ventas.csv", "../ventas.csv", "./ventas.csv", "/ventas.csv"]) {
      const error = await rejection(() => readAll(session, { file }));
      expect(seen(error).errorClass, file).toBe("configuration");
    }
    expect(drive.stats.requests.length).toBe(before);
  });

  it("un archivo de una subcarpeta no se encuentra aunque la cuenta lo vea por la carpeta", async () => {
    const { drive, folder, config } = await rig();
    const sub = drive.addFolder("2031", folder.id);
    const deep = drive.addFile(sub.id, "solo-abajo.csv", "id\n7\n");
    const session = await openWith(config);
    const error = await rejection(() => readAll(session, { file: "solo-abajo.csv" }));
    expect(seen(error).message).toBe("The file is not in the folder");
    expect(downloadsOf(drive, deep)).toBe(0);
    // Not even naming the subfolder as if it were a file.
    const folderError = await rejection(() => readAll(session, { file: "2031", format: "text" }));
    expect(seen(folderError).message).toBe("That name is of a folder, not a file");
  });

  it("un acceso directo no se sigue, y un documento propio del servicio no se baja", async () => {
    const { drive, folder, config } = await rig();
    drive.addFile(folder.id, "atajo.csv", "", { mimeType: "application/vnd.google-apps.shortcut" });
    drive.addFile(folder.id, "planilla.csv", "", {
      mimeType: "application/vnd.google-apps.spreadsheet",
    });
    const session = await openWith(config);
    const shortcut = await rejection(() => readAll(session, { file: "atajo.csv" }));
    expect(seen(shortcut)).toMatchObject({
      errorClass: "configuration",
      message: "That name is of a shortcut",
    });
    const native = await rejection(() => readAll(session, { file: "planilla.csv" }));
    expect(seen(native).message).toBe("That file is a document of the service, not a file");
    expect(drive.stats.downloads.size).toBe(0);
  });

  it("dos archivos con el mismo nombre en la carpeta no se adivinan, y uno en la papelera no cuenta", async () => {
    const { drive, folder, config } = await rig();
    drive.addFile(folder.id, "doble.csv", "id\n1\n");
    drive.addFile(folder.id, "doble.csv", "id\n2\n");
    const trashed = drive.addFile(folder.id, "viejo.csv", "id\n3\n");
    trashed.trashed = true;
    const session = await openWith(config);
    const twice = await rejection(() => readAll(session, { file: "doble.csv" }));
    expect(seen(twice).message).toBe("Two files in the folder have that name");
    const old = await rejection(() => readAll(session, { file: "viejo.csv" }));
    expect(seen(old).message).toBe("The file is not in the folder");
  });
});

describe("las listas del proveedor, en páginas", () => {
  it("una lista con páginas cortas o vacías se recorre hasta el final", async () => {
    const { drive, folder, config } = await rig();
    drive.addFile(folder.id, "doble.csv", "id\n1\n");
    drive.addFile(folder.id, "doble.csv", "id\n2\n");
    // The first page arrives empty: the file is on the second, and the repeated one on the fourth.
    drive.listing = { shortPages: true };
    const report = await connector.test(config, context());
    expect(report.ok).toBe(true);
    expect(report.writeAccess).toBe("not_detected");
    const session = await openWith(config);
    expect((await readAll(session, { file: "ventas.csv" })).rows).toEqual(CSV_ROWS);
    const twice = await rejection(() => readAll(session, { file: "doble.csv" }));
    expect(seen(twice).message).toBe("Two files in the folder have that name");
  });

  it("una búsqueda que el proveedor no da por completa no dice que el archivo falta", async () => {
    const { drive, config } = await rig();
    const session = await openWith(config);
    drive.listing = { incomplete: true };
    for (const file of ["ventas.csv", "no-esta.csv"]) {
      const error = await rejection(() => readAll(session, { file }));
      expect(seen(error), file).toMatchObject({
        errorClass: "unavailable",
        message: "The service did not say the list is complete",
      });
    }
    expect(drive.stats.downloads.size).toBe(0);
  });
});

describe("destinos y redirecciones (tarea 4)", () => {
  it("una dirección de metadatos como API o como ficha no pasa de resolve", async () => {
    const { config } = await rig();
    for (const address of [
      "http://169.254.169.254",
      "http://[::ffff:169.254.169.254]",
      "http://[fd00:ec2::254]",
    ]) {
      for (const change of [{ apiUrl: address }, { tokenUrl: `${address}/token` }]) {
        const report = await connector.test({ ...config, ...change }, context());
        expect(stepsOf(report), address).toEqual(["resolve:failed"]);
        expect(report.steps[0]?.error?.message, address).toBe("That destination is not allowed");
      }
    }
  });

  it("una dirección con usuario y contraseña no pasa de resolve, como API ni como ficha", async () => {
    const { drive, config } = await rig();
    const withUser = (address: string) =>
      address.replace("http://", "http://usuario:clave-inventada@");
    const before = drive.stats.requests.length;
    for (const [change, message] of [
      [
        { apiUrl: withUser(drive.apiUrl) },
        "The files API address cannot carry a user or a password",
      ],
      [
        { tokenUrl: withUser(drive.tokenUrl) },
        "The access token address cannot carry a user or a password",
      ],
    ] as const) {
      const report = await connector.test({ ...config, ...change }, context());
      expect(stepsOf(report), message).toEqual(["resolve:failed"]);
      expect(report.steps[0]?.error?.message).toBe(message);
      expect(JSON.stringify(report)).not.toContain("clave-inventada");
    }
    expect(drive.stats.requests.length).toBe(before);
  });

  it("una red interna no se alcanza si la instalación no la permite", async () => {
    const { drive, config } = await rig();
    const policy = networkPolicyFrom({ privateNetworks: "127.0.0.1/32" });
    if (!policy.ok) throw new Error("bad policy");
    const network = createGuardedNetwork({
      policy: policy.policy,
      resolve: async (host) => (host === "interno.ejemplo.test" ? ["10.1.2.3"] : ["127.0.0.1"]),
      timeoutMs: 5_000,
    });
    const port = new URL(drive.apiUrl).port;
    const report = await connector.test(
      { ...config, apiUrl: `http://interno.ejemplo.test:${port}` },
      context(undefined, network),
    );
    expect(stepsOf(report)).toEqual(["resolve:failed"]);
    expect(report.steps[0]?.error?.message).toBe("That destination is not allowed");
  });

  it("el cambio de ficha que redirige no se sigue: el pedido firmado no sale de su dirección", async () => {
    const { config } = await rig();
    const { trap, jumpUrl } = await trapAndJump();
    const report = await connector.test(
      { ...config, tokenUrl: `${jumpUrl}/oauth2/token` },
      context(),
    );
    expect(report.steps.at(-1)).toMatchObject({ step: "authenticate", status: "failed" });
    expect(report.steps.at(-1)?.error).toMatchObject({
      errorClass: "configuration",
      message: "The service answered with a redirection",
    });
    expect(trap.hits).toBe(0);
  });

  it("la API que redirige no se sigue: la ficha no sale de la dirección de la API", async () => {
    const { config } = await rig();
    const { trap, jumpUrl } = await trapAndJump();
    const report = await connector.test({ ...config, apiUrl: jumpUrl }, context());
    expect(report.steps.find((step) => step.step === "read")?.error).toMatchObject({
      errorClass: "configuration",
      message: "The service answered with a redirection",
    });
    expect(trap.hits).toBe(0);
  });

  it("un contenido que redirige no se sigue, ni al probar ni al leer", async () => {
    const { drive, config } = await rig();
    const { trap, trapUrl } = await trapAndJump();
    drive.redirectDownloads = `${trapUrl}/contenido`;
    const report = await connector.test(config, context());
    expect(report.steps.find((step) => step.step === "read")?.error?.message).toBe(
      "The service answered with a redirection",
    );
    const session = await openWith(config);
    const error = await rejection(() => readAll(session, { file: "ventas.csv" }));
    expect(seen(error)).toMatchObject({
      errorClass: "configuration",
      message: "The service answered with a redirection",
    });
    expect(trap.hits).toBe(0);
  });
});

describe("solo lectura, con el permiso más chico", () => {
  it("cada ficha pide solo el permiso de lectura y nada intenta escribir", async () => {
    const { drive, config } = await rig();
    await connector.test(config, context());
    const session = await openWith(config);
    await readAll(session, { file: "ventas.csv" });
    expect(drive.stats.grants.length).toBeGreaterThan(0);
    expect(new Set(drive.stats.grants)).toEqual(new Set([DRIVE_READ_ONLY_SCOPE]));
    expect(
      drive.stats.requests.every(
        (request) => request.method === "GET" || request.path === "/oauth2/token",
      ),
    ).toBe(true);
    expect(drive.stats.writes).toBe(0);
  });

  it("si la cuenta puede editar la carpeta o algo que ve, la prueba lo dice", async () => {
    const { drive, folder } = await rig();
    const editor = drive.addAccount("editora");
    drive.share(folder, editor, "writer");
    const partial = drive.addAccount("editora-parcial");
    drive.share(folder, partial, "reader");
    const elsewhere = drive.addFolder("Otra");
    drive.share(drive.addFile(elsewhere.id, "notas.csv", "id\n1\n"), partial, "writer");
    for (const account of [editor, partial]) {
      const report = await connector.test(
        { ...driveConfig(drive, folder, account), testFile: "ventas.csv" },
        context(),
      );
      expect(report.ok).toBe(true);
      expect(report.writeAccess).toBe("detected");
    }
    expect(drive.stats.writes).toBe(0);
  });
});

// Review of task 22: what the write warning did not get to look at is not a "cannot".
describe("la advertencia de escritura no dice que no puede escribir sin haberlo mirado todo", () => {
  /** The `write_check` step of the test, without a test file: that way the test reaches it. */
  async function writeCheckOf(config: FieldValues) {
    const { testFile: _testFile, ...withoutTestFile } = config;
    const report = await connector.test(withoutTestFile, context());
    expect(report.ok).toBe(true);
    return { report, step: report.steps.find((step) => step.step === "write_check") };
  }

  it("si el proveedor no da la lista por completa, queda en unknown", async () => {
    const { drive, config } = await rig();
    // With the complete list, it is known.
    expect((await writeCheckOf(config)).report.writeAccess).toBe("not_detected");
    drive.listing = { incomplete: true };
    const { report, step } = await writeCheckOf(config);
    expect(report.writeAccess).toBe("unknown");
    expect(step).toMatchObject({
      status: "skipped",
      error: { errorClass: "unavailable", message: "The service did not say the list is complete" },
    });
  });

  it("si la cuenta ve más archivos que el tope, queda en unknown aunque no edite ninguno de los que miró", async () => {
    const { drive, folder, config } = await rig();
    // The folder and `ventas.csv` are already two: with these, the account sees one more than the
    // cap.
    for (let index = 0; index < MAX_WRITE_CHECK_FILES - 1; index += 1) {
      drive.addFile(folder.id, `archivo-${index}.csv`, "id\n1\n");
    }
    const { report, step } = await writeCheckOf(config);
    expect(report.writeAccess).toBe("unknown");
    expect(step).toMatchObject({ status: "skipped", error: { errorClass: "limit_exceeded" } });
    expect(drive.stats.writes).toBe(0);
  });

  it("justo en el tope, se miraron todos y se sabe", async () => {
    const { drive, folder, config } = await rig();
    for (let index = 0; index < MAX_WRITE_CHECK_FILES - 2; index += 1) {
      drive.addFile(folder.id, `archivo-${index}.csv`, "id\n1\n");
    }
    expect((await writeCheckOf(config)).report.writeAccess).toBe("not_detected");
  });
});

describe("la llave y la ficha no salen", () => {
  it("una llave que no es de la cuenta falla al identificarse, y no se repite", async () => {
    const { drive, folder, reader } = await rig();
    const other = drive.addAccount("otra");
    const own = JSON.parse(reader.credentials) as Record<string, unknown>;
    const theirs = JSON.parse(other.credentials) as Record<string, unknown>;
    const forged = JSON.stringify({ ...own, private_key: theirs.private_key });
    const config = { ...driveConfig(drive, folder, reader), credentials: forged };
    const report = await connector.test(config, context());
    const failed = report.steps.at(-1);
    expect(failed).toMatchObject({ step: "authenticate", status: "failed" });
    expect(failed?.error?.errorClass).toBe("authentication");
    const error = await rejection(() => connector.open(config, context()));
    const text = `${JSON.stringify(report)}\n${seen(error).text}`;
    const key = String(theirs.private_key);
    expect(text).not.toContain(key.slice(40, 120));
    expect(text).not.toContain("PRIVATE KEY");
  });

  it("ningún error, informe ni registro lleva la llave, el pedido firmado ni la ficha", async () => {
    const { drive, config, reader } = await rig();
    const logs = createTestContext();
    const outputs: unknown[] = [await connector.test(config, context(logs))];
    const session = await connector.open(config, context(logs));
    closers.push(() => session.close());
    outputs.push(await readAll(session, { file: "ventas.csv" }));
    for (const file of ["no-esta.csv", "2031/ventas.csv", "../ventas.csv"]) {
      outputs.push(seen(await rejection(() => readAll(session, { file }))).text);
    }
    // A token the provider no longer accepts: another is asked, and the rejection does not repeat
    // it either.
    const issued = drive.stats.tokens.length;
    drive.revokeTokens();
    outputs.push(await readAll(session, { file: "ventas.csv" }));
    expect(drive.stats.tokens.length).toBe(issued + 1);
    const text = `${JSON.stringify(outputs)}\n${JSON.stringify(logs.logged)}`;
    const key = String((JSON.parse(reader.credentials) as { private_key: unknown }).private_key);
    expect(text).not.toContain(key.slice(40, 120));
    expect(drive.stats.tokens.length).toBeGreaterThan(1);
    for (const token of drive.stats.tokens) expect(text).not.toContain(token);
    expect(drive.stats.assertions.length).toBeGreaterThan(1);
    for (const assertion of drive.stats.assertions) {
      // The signature is the secret part of the request; the other two parts are data the person
      // sees.
      expect(text).not.toContain(assertion.split(".")[2] ?? assertion);
    }
  });

  it("un servidor al que no se llega falla al conectar, no al identificarse", async () => {
    const { config } = await rig();
    const report = await connector.test(
      { ...config, apiUrl: "http://127.0.0.1:1", tokenUrl: "http://127.0.0.1:1/oauth2/token" },
      context(),
    );
    expect(report.steps.at(-1)).toMatchObject({ step: "connect", status: "failed" });
  });
});

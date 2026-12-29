/**
 * The remote file connector against its simulated sources, through the real network gateway. Each
 * point of task 22 that belongs to the connector has its test here: read only and only inside the
 * chosen place, internal destinations rejected also after a redirect, secrets that do not come out,
 * the same text check as an uploaded file and the fingerprint between the two downloads of a read.
 */
import { createServer, type Server } from "node:http";
import {
  type AnyConnector,
  type CommonType,
  type ConnectorContext,
  type ConnectorNetwork,
  type ConnectorSession,
  type ExecutionLimits,
  type FieldValues,
  type ResultCursor,
  type Row,
  readStoredResourceOptions,
  type TestReport,
  toSourceErrorData,
} from "@mixto/connectors";
import {
  createGuardedNetwork,
  DEFAULT_NETWORK_POLICY,
  type NetworkPolicy,
  networkPolicyFrom,
} from "@mixto/connectors/network";
import { createTestContext } from "@mixto/connectors/testing";
import { isAppError, toPublicError } from "@mixto/core";
import { fileOptionsOf } from "@mixto/source-kit/file-options";
import { readFile } from "@mixto/source-kit/file-reader";
import { uploadedText } from "@mixto/source-kit/testing/csv-text";
import { workbookBytes } from "@mixto/source-kit/testing/workbook";
import { afterEach, describe, expect, it } from "vitest";
import { createRemoteFileConnector } from "./connector";
import { linkProvider, MAX_REDIRECTS } from "./providers/link";
import { PROBE_NAME, s3Provider } from "./providers/s3";
import {
  type SimStoreKey,
  type SimulatedLinks,
  type SimulatedStore,
  STORE_BUCKET,
  STORE_PREFIX,
  STORE_REGION,
  startSimulatedLinks,
  startSimulatedStore,
  storeConfig,
} from "./testing";

const WIDE: ExecutionLimits = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 60_000 };
const connector: AnyConnector = createRemoteFileConnector();

const CSV = "id,nombre,monto\n1,Ana,10.5\n2,Beto,20\n3,Carla,\n";
// A decimal written in a file is read exact, as text: the `decimal` type.
const CSV_ROWS: Row[] = [
  [1, "Ana", "10.5"],
  [2, "Beto", "20"],
  [3, "Carla", null],
];

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close().catch(() => undefined);
});

function policyOf(privateNetworks: string): NetworkPolicy {
  const result = networkPolicyFrom({ privateNetworks });
  if (!result.ok) throw new Error("bad policy");
  return result.policy;
}

function contextWith(network: ConnectorNetwork): ConnectorContext {
  const logs = createTestContext();
  return { signal: logs.signal, network, log: logs.log };
}

const guarded = (policy: NetworkPolicy = DEFAULT_NETWORK_POLICY) =>
  createGuardedNetwork({ policy, timeoutMs: 5_000 });

async function openWith(
  config: FieldValues,
  context: ConnectorContext,
  using: AnyConnector = connector,
): Promise<ConnectorSession> {
  const session = await using.open(config, context);
  closers.push(() => session.close());
  return session;
}

async function start(
  session: ConnectorSession,
  options: FieldValues,
  extra: { limits?: Partial<ExecutionLimits>; typeOverrides?: Record<string, CommonType> } = {},
): Promise<ResultCursor> {
  const read = session.read;
  if (!read) throw new Error("the session has no read method");
  return read.call(
    session,
    {
      options,
      limits: { ...WIDE, ...extra.limits },
      ...(extra.typeOverrides ? { typeOverrides: extra.typeOverrides } : {}),
    },
    { signal: new AbortController().signal },
  );
}

async function readAll(
  session: ConnectorSession,
  options: FieldValues,
  extra: Parameters<typeof start>[2] = {},
): Promise<{ columns: ResultCursor["columns"]; rows: Row[] }> {
  const cursor = await start(session, options, extra);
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

/** The error class and everything seen of it, to look for secrets. */
function seen(error: unknown): { errorClass: string | undefined; text: string } {
  const data = toSourceErrorData(error);
  return {
    errorClass: data?.errorClass,
    text: `${error instanceof Error ? error.message : String(error)}\n${JSON.stringify(data)}\n${JSON.stringify(toPublicError(error))}`,
  };
}

/**
 * A name that does not serve is rejected before touching the network: as the connector's
 * `configuration`, or before, as the contract's `validation_failed` (a control character in a
 * single-line field).
 */
function rejectedEarly(error: unknown): boolean {
  return (
    seen(error).errorClass === "configuration" ||
    (isAppError(error) && error.code === "validation_failed")
  );
}

function stepsOf(report: TestReport): string[] {
  return report.steps.map((step) => `${step.step}:${step.status}`);
}

// ── Link ─────────────────────────────────────────────────────────────────────────────────────

async function links(): Promise<SimulatedLinks> {
  const sim = await startSimulatedLinks();
  closers.push(() => sim.close());
  sim.put("ventas.csv", CSV);
  return sim;
}

const linkTo = (link: string, more: FieldValues = {}): FieldValues => ({
  provider: "link",
  link,
  allowPlainHttp: true,
  ...more,
});

describe("enlace a un archivo", () => {
  it("lee el archivo y la prueba de conexión pasa por todos sus pasos", async () => {
    const sim = await links();
    const context = contextWith(guarded());
    const config = linkTo(sim.fileLink("ventas.csv"));
    const report = await connector.test(config, context);
    expect(stepsOf(report)).toEqual([
      "resolve:passed",
      "connect:passed",
      "authenticate:passed",
      "read:passed",
      "write_check:skipped",
    ]);
    expect(report.writeAccess).toBe("unknown");
    const session = await openWith(config, context);
    const { columns, rows } = await readAll(session, {});
    expect(columns).toEqual([
      { name: "id", type: "integer" },
      { name: "nombre", type: "text" },
      { name: "monto", type: "decimal" },
    ]);
    expect(rows).toEqual(CSV_ROWS);
    expect(sim.stats.writes).toBe(0);
    expect(new Set(sim.stats.requests.map((request) => request.method))).toEqual(new Set(["GET"]));
  });

  it("un enlace a un archivo no deja nombrar otro", async () => {
    const sim = await links();
    const session = await openWith(linkTo(sim.fileLink("ventas.csv")), contextWith(guarded()));
    const before = sim.stats.requests.length;
    const error = seen(await rejection(() => readAll(session, { file: "otro.csv" })));
    expect(error.errorClass).toBe("configuration");
    expect(sim.stats.requests.length).toBe(before);
  });

  it("un enlace que no se acepta falla en authenticate, sin repetir el enlace", async () => {
    const sim = await links();
    const link = sim.fileLink("ventas.csv", "clave-equivocada-del-enlace");
    const report = await connector.test(linkTo(link), contextWith(guarded()));
    const failed = report.steps.at(-1);
    expect(failed?.step).toBe("authenticate");
    expect(failed?.error?.errorClass).toBe("authentication");
    const text = JSON.stringify(report);
    expect(text).not.toContain("clave-equivocada-del-enlace");
    expect(text).not.toContain(sim.key);
  });

  it("rechaza una respuesta comprimida y una más grande que el tope", async () => {
    const sim = await links();
    sim.put("comprimido.csv", { bytes: new TextEncoder().encode(CSV), contentEncoding: "gzip" });
    sim.put("sin-largo.csv", { bytes: new TextEncoder().encode(CSV), unsized: true });
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));
    expect(
      seen(await rejection(() => readAll(session, { file: "comprimido.csv" }))).errorClass,
    ).toBe("configuration");
    // Announced larger than the cap: nothing is read.
    const over = seen(
      await rejection(() =>
        readAll(session, { file: "ventas.csv" }, { limits: { maxBytesRead: 10 } }),
      ),
    );
    expect(over.errorClass).toBe("limit_exceeded");
    // Without an announced length, it is cut on passing the cap.
    const unsized = seen(
      await rejection(() =>
        readAll(session, { file: "sin-largo.csv" }, { limits: { maxBytesRead: 10 } }),
      ),
    );
    expect(unsized.errorClass).toBe("limit_exceeded");
  });
});

describe("enlace a una carpeta", () => {
  it("lee archivos de la carpeta por su nombre, también en subcarpetas", async () => {
    const sim = await links();
    sim.put("2031/marzo ventas.csv", CSV);
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));
    expect((await readAll(session, { file: "ventas.csv" })).rows).toEqual(CSV_ROWS);
    expect((await readAll(session, { file: "2031/marzo ventas.csv" })).rows).toEqual(CSV_ROWS);
  });

  it("ningún nombre sale de la carpeta, y se rechaza sin tocar la red", async () => {
    const sim = await links();
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));
    const before = sim.stats.requests.length;
    for (const file of [
      "../ventas.csv",
      "a/../../ventas.csv",
      "./ventas.csv",
      "/ventas.csv",
      "a//ventas.csv",
      "a\\ventas.csv",
      "ventas.csv\u0000",
      "ventas\n.csv",
      "",
    ]) {
      expect(
        rejectedEarly(await rejection(() => readAll(session, { file }))),
        JSON.stringify(file),
      ).toBe(true);
    }
    expect(sim.stats.requests.length).toBe(before);
  });

  it("un nombre codificado que subiría de carpeta no se pide, y otro con %2F sí", async () => {
    const sim = await links();
    sim.put("a%2fventas.csv", CSV);
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));
    const before = sim.stats.requests.length;
    expect(
      rejectedEarly(await rejection(() => readAll(session, { file: "..%2fsecreto.csv" }))),
    ).toBe(true);
    expect(sim.stats.requests.length).toBe(before);
    // Without dots that go up, the name is asked as a single file, encoded once.
    expect((await readAll(session, { file: "a%2fventas.csv" })).rows).toEqual(CSV_ROWS);
    expect(sim.stats.requests.at(-1)?.path).toBe("/compartido/***/a%252fventas.csv");
  });

  it("sin archivo de prueba, la prueba salta authenticate y read", async () => {
    const sim = await links();
    const report = await connector.test(linkTo(sim.folderLink()), contextWith(guarded()));
    expect(stepsOf(report)).toEqual([
      "resolve:passed",
      "connect:passed",
      "authenticate:skipped",
      "read:skipped",
      "write_check:skipped",
    ]);
  });

  it("con una carpeta, un archivo de prueba que ya no está se dice al probar y al abrir", async () => {
    const sim = await links();
    const config = linkTo(sim.folderLink(), { testFile: "borrado.csv" });
    const report = await connector.test(config, contextWith(guarded()));
    const failed = report.steps.at(-1);
    expect(failed).toMatchObject({ step: "authenticate", status: "failed" });
    expect(JSON.stringify(failed)).toContain("the test file is no longer in the folder");
    const opened = await connector.open(config, contextWith(guarded())).then(
      () => null,
      (error: unknown) => error,
    );
    const why = seen(opened);
    expect(why.errorClass).toBe("authentication");
    expect(why.text).toContain("the test file is no longer in the folder");
    expect(why.text).not.toContain(sim.key);
  });

  it("un archivo que no está es configuration", async () => {
    const sim = await links();
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));
    expect(seen(await rejection(() => readAll(session, { file: "no-esta.csv" }))).errorClass).toBe(
      "configuration",
    );
  });
});

describe("redirecciones y destinos internos (tarea 4)", () => {
  // Only this machine at 127.0.0.1: the rule of an installation that does not let one reach its
  // network.
  const onlyThisHost = () => policyOf("127.0.0.1/32");

  it("sigue una redirección por la puerta, hasta cinco", async () => {
    const sim = await links();
    let link = sim.fileLink("ventas.csv");
    for (let hop = 0; hop < MAX_REDIRECTS; hop += 1) link = sim.redirect(link, hop % 2 ? 301 : 307);
    const session = await openWith(linkTo(link), contextWith(guarded(onlyThisHost())));
    // The link name (`/salto/4`) does not say the format: it is chosen.
    expect((await readAll(session, { format: "text" })).rows).toEqual(CSV_ROWS);
    // One more is too many.
    const tooMany = sim.redirect(link);
    const error = seen(await rejection(() => openWith(linkTo(tooMany), contextWith(guarded()))));
    expect(error.errorClass).toBe("configuration");
  });

  it("rechaza una redirección a otra dirección interna de la máquina o de la red", async () => {
    const sim = await links();
    const port = new URL(sim.origin).port;
    for (const destination of [
      `http://127.0.0.2:${port}/compartido/${sim.key}/ventas.csv`,
      `http://10.0.0.7:${port}/compartido/${sim.key}/ventas.csv`,
      `http://[::1]:${port}/compartido/${sim.key}/ventas.csv`,
    ]) {
      const link = sim.redirect(destination);
      const report = await connector.test(linkTo(link), contextWith(guarded(onlyThisHost())));
      const failed = report.steps.at(-1);
      expect(failed?.status, destination).toBe("failed");
      expect(failed?.error?.errorClass).toBe("configuration");
      expect(failed?.error?.message).toBe("That destination is not allowed");
      expect(JSON.stringify(report)).not.toContain(sim.key);
      expect(JSON.stringify(report)).not.toContain("/compartido/");
    }
    // The gateway let none arrive: the server only saw the hops.
    expect(sim.stats.requests.every((request) => request.path.startsWith("/salto/"))).toBe(true);
  });

  it("rechaza siempre una redirección a una dirección de metadatos, aunque la red interna se permita", async () => {
    const sim = await links();
    for (const destination of [
      "http://169.254.169.254/latest/meta-data/",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
      "http://[fd00:ec2::254]/latest/meta-data/",
      "http://169.254.170.2/v2/credentials",
    ]) {
      const link = sim.redirect(destination);
      const report = await connector.test(linkTo(link), contextWith(guarded()));
      const failed = report.steps.at(-1);
      expect(failed?.status, destination).toBe("failed");
      expect(failed?.error?.message, destination).toBe("That destination is not allowed");
    }
  });

  it("rechaza un nombre que lleva a una red interna, directo o en una redirección", async () => {
    const sim = await links();
    const port = new URL(sim.origin).port;
    // Only this machine at 127.0.0.1, and a name that leads to the internal network.
    const network = createGuardedNetwork({
      policy: onlyThisHost(),
      resolve: async (host) => (host === "interno.ejemplo.test" ? ["10.1.2.3"] : ["203.0.113.9"]),
      timeoutMs: 5_000,
    });
    const internal = `http://interno.ejemplo.test:${port}/compartido/${sim.key}/ventas.csv`;
    const direct = await connector.test(linkTo(internal), contextWith(network));
    expect(stepsOf(direct)).toEqual(["resolve:failed"]);
    const jumped = await connector.test(linkTo(sim.redirect(internal)), contextWith(network));
    const failed = jumped.steps.at(-1);
    expect(failed?.status).toBe("failed");
    expect(failed?.error?.message).toBe("That destination is not allowed");
    for (const report of [direct, jumped]) {
      // The gateway names the server it rejected; never the path, where the key goes.
      const text = JSON.stringify(report);
      expect(text).not.toContain(sim.key);
      expect(text).not.toContain("/compartido/");
    }
    expect(sim.stats.requests.every((request) => request.path.startsWith("/salto/"))).toBe(true);
  });

  it("un enlace directo a metadatos no pasa de resolve", async () => {
    const report = await connector.test(
      linkTo("http://169.254.169.254/latest/meta-data/iam/security-credentials/"),
      contextWith(guarded()),
    );
    expect(stepsOf(report)).toEqual(["resolve:failed"]);
    expect(report.steps[0]?.error?.message).toBe("That destination is not allowed");
  });

  it("un salto a http no pasa si la conexión no permite direcciones sin cifrado", async () => {
    // What is looked at is the address, before reaching the network: the gateway is not consulted.
    const fetches: string[] = [];
    const network: ConnectorNetwork = {
      endpoint: async (target) => ({
        host: "203.0.113.5",
        port: target.port,
        serverName: target.host,
      }),
      fetch: async (input) => {
        fetches.push(String(input));
        return new Response(null, {
          status: 302,
          headers: { location: "http://archivos.ejemplo.test/ventas.csv" },
        });
      },
    };
    const report = await connector.test(
      { provider: "link", link: "https://archivos.ejemplo.test/compartido/clave-larga/ventas.csv" },
      contextWith(network),
    );
    const failed = report.steps.at(-1);
    expect(failed?.error?.errorClass).toBe("configuration");
    expect(fetches).toHaveLength(1);
  });

  it("una redirección a otro esquema o sin destino se rechaza", async () => {
    const sim = await links();
    for (const location of ["ftp://archivos.ejemplo.test/ventas.csv", "file:///etc/passwd"]) {
      const report = await connector.test(linkTo(sim.redirect(location)), contextWith(guarded()));
      expect(report.steps.at(-1)?.error?.errorClass).toBe("configuration");
    }
  });
});

describe("el enlace es un secreto", () => {
  it("no aparece en errores, informes ni registros, ni entero ni su clave", async () => {
    const sim = await links();
    const logs = createTestContext();
    const context: ConnectorContext = { signal: logs.signal, network: guarded(), log: logs.log };
    const texts: string[] = [];
    texts.push(
      JSON.stringify(
        await connector.test(linkTo(sim.folderLink(), { testFile: "no.csv" }), context),
      ),
    );
    texts.push(JSON.stringify(await connector.test(linkTo(sim.fileLink("falta.csv")), context)));
    const session = await openWith(linkTo(sim.folderLink()), context);
    texts.push(seen(await rejection(() => readAll(session, { file: "falta.csv" }))).text);
    sim.put("binario.csv", { bytes: new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0, 0xff, 0]) });
    texts.push(seen(await rejection(() => readAll(session, { file: "binario.csv" }))).text);
    texts.push(JSON.stringify(logs.logged));
    for (const text of texts) {
      expect(text).not.toContain(sim.key);
      expect(text).not.toContain(sim.origin);
    }
  });
});

// ── What is read like an uploaded file ───────────────────────────────────────────────────────

describe("la misma lectura que un archivo subido", () => {
  it("rechaza un archivo que no es texto, con la revisión de las subidas", async () => {
    const sim = await links();
    sim.put("planilla.csv", {
      bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0, 0]),
    });
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));
    const error = await rejection(() => readAll(session, { file: "planilla.csv" }));
    expect(seen(error).errorClass).toBe("configuration");
    expect(error instanceof Error ? error.message : "").toBe("The file is not text");
  });

  it("en automático, una extensión que no se conoce pide elegir el formato", async () => {
    const sim = await links();
    sim.put("ventas.dat", CSV);
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));
    const before = sim.stats.requests.length;
    expect(seen(await rejection(() => readAll(session, { file: "ventas.dat" }))).errorClass).toBe(
      "configuration",
    );
    expect(sim.stats.requests.length).toBe(before);
    expect((await readAll(session, { file: "ventas.dat", format: "text" })).rows).toEqual(CSV_ROWS);
  });

  it("un libro de Excel se baja una vez y se lee con su hoja, en automático o eligiendo el formato", async () => {
    const sim = await links();
    const book = workbookBytes([
      { name: "Borrador", rows: [["nada"]], hidden: true },
      {
        name: "Ventas",
        rows: [
          ["id", "region", "monto"],
          [1, "norte", 10.5],
          [2, "sur", 20],
        ],
      },
      { name: "Abril", rows: [["id"], [7]] },
    ]);
    sim.put("ventas.xlsx", { bytes: book });
    sim.put("sin-extension", { bytes: book });
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));
    const read = await readAll(session, { file: "ventas.xlsx" });
    expect(read.columns.map((column) => column.type)).toEqual(["integer", "text", "decimal"]);
    expect(read.rows).toEqual([
      [1, "norte", "10.5"],
      [2, "sur", "20"],
    ]);
    // The types are inferred on the in-memory workbook: it is not downloaded twice.
    expect(sim.stats.downloads.get("ventas.xlsx")).toBe(1);
    expect((await readAll(session, { file: "ventas.xlsx", sheet: "Abril" })).rows).toEqual([[7]]);
    expect((await readAll(session, { file: "sin-extension", format: "excel" })).rows).toHaveLength(
      2,
    );
  });

  it("un libro leído como texto, o un texto leído como libro, se rechaza", async () => {
    const sim = await links();
    sim.put("ventas.xlsx", { bytes: workbookBytes([{ name: "Hoja1", rows: [["id"], [1]] }]) });
    sim.put("ventas.csv", CSV);
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));
    const asText = await rejection(() => readAll(session, { file: "ventas.xlsx", format: "text" }));
    expect(asText instanceof Error ? asText.message : "").toBe("The file is not text");
    const asBook = await rejection(() => readAll(session, { file: "ventas.csv", format: "excel" }));
    expect(seen(asBook).errorClass).toBe("configuration");
    expect(asBook instanceof Error ? asBook.message : "").toBe("The file is not an Excel workbook");
  });

  it("un JSON da la misma tabla que subido, por su extensión o eligiendo el formato", async () => {
    const sim = await links();
    const document = JSON.stringify({
      datos: [
        { id: 1, cliente: { nombre: "Ana" }, etiquetas: ["a"], dia: "2031-03-04" },
        { id: 2, cliente: null, etiquetas: [], dia: null, extra: 10.5 },
      ],
    });
    const lines = '{"id":1,"dia":"2031-03-04"}\n{"id":2}\n';
    sim.put("ventas.json", document);
    sim.put("ventas.ndjson", lines);
    sim.put("sin-extension", document);
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));

    const uploaded = async (name: string, text: string, kind: "json" | "jsonl") => {
      const cursor = await readFile({
        upload: uploadedText(name, text),
        kind,
        options: fileOptionsOf({ recordsPath: "datos" }),
        typeOverrides: {},
        limits: WIDE,
        signal: new AbortController().signal,
        onClose: () => {},
      });
      const rows: Row[] = [];
      for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
        rows.push(...batch);
      }
      await cursor.close();
      return { columns: cursor.columns, rows };
    };

    const expected = await uploaded("ventas.json", document, "json");
    expect(expected.columns.map((column) => `${column.name}:${column.type}`)).toEqual([
      "id:integer",
      "cliente.nombre:text",
      "etiquetas:json",
      "dia:date",
      "extra:decimal",
    ]);
    expect(await readAll(session, { file: "ventas.json", recordsPath: "datos" })).toEqual(expected);
    expect(
      await readAll(session, { file: "sin-extension", format: "json", recordsPath: "datos" }),
    ).toEqual(expected);
    expect(await readAll(session, { file: "ventas.ndjson" })).toEqual(
      await uploaded("ventas.ndjson", lines, "jsonl"),
    );
  });

  it("no lee contenido subido ni rutas de un catálogo", async () => {
    const sim = await links();
    const session = await openWith(linkTo(sim.fileLink("ventas.csv")), contextWith(guarded()));
    const read = session.read;
    if (!read) throw new Error("no read");
    const upload = {
      name: "a.csv",
      size: 3,
      async *stream() {
        yield new TextEncoder().encode("a\n1");
      },
    };
    const call = { signal: new AbortController().signal };
    for (const request of [
      { options: {}, upload, limits: WIDE },
      { options: {}, resource: ["ventas.csv"], limits: WIDE },
    ]) {
      expect(seen(await rejection(() => read.call(session, request, call))).errorClass).toBe(
        "configuration",
      );
    }
  });

  it("si el archivo cambia entre las dos descargas, la lectura falla y no mezcla", async () => {
    const sim = await links();
    sim.onDownload = (name, delivered) => {
      if (name === "ventas.csv" && delivered === 1)
        sim.put("ventas.csv", "id,nombre,monto\n9,Otro,1\n");
    };
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));
    const error = seen(await rejection(() => readAll(session, { file: "ventas.csv" })));
    expect(error.errorClass).toBe("unavailable");
    expect(error.text).toContain("The file changed while it was being read");
  });

  it("también si la segunda descarga se corta en el tope de filas", async () => {
    const sim = await links();
    sim.onDownload = (name, delivered) => {
      if (name === "ventas.csv" && delivered === 1)
        sim.put("ventas.csv", "id,nombre,monto\n9,Otro,1\n");
    };
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));
    const error = seen(
      await rejection(() => readAll(session, { file: "ventas.csv" }, { limits: { maxRows: 1 } })),
    );
    expect(error.errorClass).toBe("unavailable");
  });

  it("con los tipos y la marca decimal elegidos baja el archivo una sola vez", async () => {
    const sim = await links();
    const session = await openWith(linkTo(sim.folderLink()), contextWith(guarded()));
    const typeOverrides = { id: "integer", nombre: "text", monto: "decimal" } as const;
    await readAll(session, { file: "ventas.csv" });
    expect(sim.stats.downloads.get("ventas.csv")).toBe(2);
    await readAll(session, { file: "ventas.csv", decimalSeparator: "point" }, { typeOverrides });
    expect(sim.stats.downloads.get("ventas.csv")).toBe(3);
    // On automatic one has to look at the values to know how the numbers are written.
    await readAll(session, { file: "ventas.csv" }, { typeOverrides });
    expect(sim.stats.downloads.get("ventas.csv")).toBe(5);
  });
});

// ── Object store ─────────────────────────────────────────────────────────────────────────────

interface StoreRig {
  readonly store: SimulatedStore;
  readonly reader: SimStoreKey;
  readonly getOnly: SimStoreKey;
}

async function storeRig(options: { host?: string } = {}): Promise<StoreRig> {
  const store = await startSimulatedStore({
    bucket: STORE_BUCKET,
    region: STORE_REGION,
    ...options,
  });
  closers.push(() => store.close());
  store.put(`${STORE_PREFIX}/ventas.csv`, CSV);
  store.put(`${STORE_PREFIX}/2031/marzo (final).csv`, CSV);
  store.put("fuera/secreto.csv", "x\n1\n");
  store.put(`${STORE_PREFIX}-hermana/ventas.csv`, "x\n1\n");
  const folder = `${STORE_PREFIX}/`;
  const reader = store.addKey({
    accessKeyId: "LLAVELECTORA0001",
    secretAccessKey: "secreto-inventado-lectora-0123456789",
    // It can read the whole container: what leaves it in the folder is the connector.
    read: [""],
    list: [""],
  });
  const getOnly = store.addKey({
    accessKeyId: "LLAVESOLOLEER002",
    secretAccessKey: "secreto-inventado-solo-leer-0123456789",
    read: [folder],
    list: [],
  });
  return { store, reader, getOnly };
}

describe("almacén de objetos", () => {
  it("lee un archivo de la carpeta con solo GET firmados, y nada fuera de ella", async () => {
    const { store, reader } = await storeRig();
    const config = { ...storeConfig(store, reader), testFile: "ventas.csv" };
    const context = contextWith(guarded());
    const report = await connector.test(config, context);
    expect(stepsOf(report)).toEqual([
      "resolve:passed",
      "connect:passed",
      "authenticate:passed",
      "read:passed",
      "write_check:skipped",
    ]);
    expect(report.writeAccess).toBe("unknown");
    const session = await openWith(config, context);
    expect((await readAll(session, { file: "ventas.csv" })).rows).toEqual(CSV_ROWS);
    expect((await readAll(session, { file: "2031/marzo (final).csv" })).rows).toEqual(CSV_ROWS);
    expect(store.stats.writes).toBe(0);
    for (const request of store.stats.requests) {
      expect(request.method).toBe("GET");
      expect(request.bucket).toBe(STORE_BUCKET);
      expect(request.key?.startsWith(`${STORE_PREFIX}/`), request.key ?? "").toBe(true);
      expect(request.code).not.toBe("SignatureDoesNotMatch");
    }
    // Identifying oneself asks at most for the first byte of the check file.
    const probe = store.stats.requests.find((request) => request.key?.endsWith(PROBE_NAME));
    expect(probe?.range).toBe("bytes=0-0");
  });

  it("ningún nombre sale de la carpeta, y se rechaza sin tocar la red", async () => {
    const { store, reader } = await storeRig();
    const session = await openWith(storeConfig(store, reader), contextWith(guarded()));
    const before = store.stats.requests.length;
    for (const file of [
      "../fuera/secreto.csv",
      "../datos-hermana/ventas.csv",
      "2031/../../fuera/secreto.csv",
      "/fuera/secreto.csv",
      ".",
      "a//b.csv",
      "a\\b.csv",
      "ventas.csv\u0007",
      "x".repeat(2000),
    ]) {
      expect(
        rejectedEarly(await rejection(() => readAll(session, { file }))),
        JSON.stringify(file),
      ).toBe(true);
    }
    expect(store.stats.requests.length).toBe(before);
  });

  it("una carpeta o un contenedor que no sirven se ven en resolve", async () => {
    const { store, reader } = await storeRig();
    const base = storeConfig(store, reader);
    for (const changes of [
      { prefix: "suite/../fuera" },
      { prefix: "suite//fuera" },
      { bucket: "Contenedor_Malo" },
      { bucket: "192.168.0.1" },
      { endpoint: `${store.endpoint}/otro-contenedor` },
      { endpoint: `${store.endpoint}?x=1` },
      { accessKeyId: "LLAVE/CON/BARRAS" },
    ]) {
      const report = await connector.test({ ...base, ...changes }, contextWith(guarded()));
      expect(stepsOf(report), JSON.stringify(changes)).toEqual(["resolve:failed"]);
    }
    // A control character does not even reach the connector: the contract rejects it.
    const control = await rejection(() =>
      connector.test({ ...base, prefix: "suite/\u0000" }, contextWith(guarded())),
    );
    expect(isAppError(control) && control.code).toBe("validation_failed");
  });

  it("con el permiso mínimo (solo leer archivos) funciona, y lo que no está se informa como permiso", async () => {
    const { store, getOnly } = await storeRig();
    const config = { ...storeConfig(store, getOnly), testFile: "ventas.csv" };
    const report = await connector.test(config, contextWith(guarded()));
    expect(report.ok).toBe(true);
    const session = await openWith(config, contextWith(guarded()));
    expect((await readAll(session, { file: "ventas.csv" })).rows).toEqual(CSV_ROWS);
    const missing = seen(await rejection(() => readAll(session, { file: "no-esta.csv" })));
    expect(missing.errorClass).toBe("permission");
    expect(missing.text).toContain("without permission to list the folder");
  });

  it("con permiso de listar, un archivo que no está es configuration", async () => {
    const { store, reader } = await storeRig();
    const session = await openWith(storeConfig(store, reader), contextWith(guarded()));
    expect(seen(await rejection(() => readAll(session, { file: "no-esta.csv" }))).errorClass).toBe(
      "configuration",
    );
  });

  it("una llave desconocida o un secreto equivocado fallan en authenticate", async () => {
    const { store, reader } = await storeRig();
    for (const changes of [
      { accessKeyId: "LLAVEQUENOEXISTE" },
      { secretAccessKey: "secreto-que-no-es-el-de-la-llave" },
    ]) {
      const report = await connector.test(
        { ...storeConfig(store, reader), ...changes },
        contextWith(guarded()),
      );
      const failed = report.steps.at(-1);
      expect(failed?.step).toBe("authenticate");
      expect(failed?.error?.errorClass).toBe("authentication");
    }
  });

  it("otra región o un reloj corrido se informan como configuration", async () => {
    const { store, reader } = await storeRig();
    const region = await connector.test(
      { ...storeConfig(store, reader), region: "otra-region-1" },
      contextWith(guarded()),
    );
    expect(region.steps.at(-1)?.error?.errorClass).toBe("configuration");
    const late = createRemoteFileConnector({
      providers: [linkProvider, s3Provider(() => new Date(Date.now() - 60 * 60 * 1000))],
    });
    const skewed = await late.test(storeConfig(store, reader), contextWith(guarded()));
    expect(skewed.steps.at(-1)?.error?.message).toBe(
      "The clocks of this server and the store differ",
    );
  });

  it("con el contenedor como nombre del servidor", async () => {
    const { store, reader } = await storeRig({ host: "almacen.ejemplo.test" });
    const network = createGuardedNetwork({
      policy: DEFAULT_NETWORK_POLICY,
      resolve: async (host) =>
        host === `${STORE_BUCKET}.almacen.ejemplo.test` ? ["127.0.0.1"] : ["203.0.113.9"],
      timeoutMs: 5_000,
    });
    const config = {
      ...storeConfig(store, reader),
      endpoint: `http://almacen.ejemplo.test:${store.port}`,
      addressing: "virtual",
    };
    const session = await openWith(config, contextWith(network));
    expect((await readAll(session, { file: "ventas.csv" })).rows).toEqual(CSV_ROWS);
  });

  it("no sigue una redirección del almacén", async () => {
    const server: Server = createServer((_request, response) => {
      response.writeHead(301, { location: "http://169.254.169.254/latest/meta-data/" }).end();
    });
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
    const report = await connector.test(
      {
        provider: "s3",
        endpoint: `http://127.0.0.1:${address.port}`,
        region: STORE_REGION,
        bucket: STORE_BUCKET,
        accessKeyId: "LLAVELECTORA0001",
        secretAccessKey: "secreto-inventado-lectora-0123456789",
        allowPlainHttp: true,
      },
      contextWith(guarded()),
    );
    expect(report.steps.at(-1)?.error?.errorClass).toBe("configuration");
  });

  it("la llave y su secreto no aparecen en errores, informes ni registros", async () => {
    const { store, reader, getOnly } = await storeRig();
    const logs = createTestContext();
    const context: ConnectorContext = { signal: logs.signal, network: guarded(), log: logs.log };
    const texts: string[] = [];
    for (const config of [
      { ...storeConfig(store, reader), testFile: "falta.csv" },
      { ...storeConfig(store, reader), secretAccessKey: "secreto-que-no-es-el-de-la-llave" },
      { ...storeConfig(store, getOnly), testFile: "falta.csv" },
      { ...storeConfig(store, reader), region: "otra-region-1" },
    ]) {
      texts.push(JSON.stringify(await connector.test(config, context)));
    }
    const session = await openWith(storeConfig(store, getOnly), context);
    texts.push(seen(await rejection(() => readAll(session, { file: "falta.csv" }))).text);
    texts.push(JSON.stringify(logs.logged));
    for (const text of texts) {
      for (const secret of [
        reader.secretAccessKey,
        reader.accessKeyId,
        getOnly.secretAccessKey,
        getOnly.accessKeyId,
        "secreto-que-no-es-el-de-la-llave",
      ]) {
        expect(text).not.toContain(secret);
      }
    }
  });

  it("una dirección de metadatos como almacén no pasa de resolve", async () => {
    const { store, reader } = await storeRig();
    const report = await connector.test(
      { ...storeConfig(store, reader), endpoint: "http://169.254.169.254" },
      contextWith(guarded()),
    );
    expect(stepsOf(report)).toEqual(["resolve:failed"]);
  });

  // Review of task 22. The network gateway rejects an address with a user, but it does not reach
  // the store: the adapter builds its own from the origin, which no longer brings it. Without the
  // connector's check, the address was accepted and a signed request went out.
  it("una dirección con usuario y contraseña no pasa de resolve, por el enlace ni por el almacén", async () => {
    const { store, reader } = await storeRig();
    const sim = await links();
    const withUser = (address: string) =>
      address.replace("http://", "http://usuario:clave-inventada@");
    const before = { store: store.stats.requests.length, links: sim.stats.requests.length };
    for (const [config, message] of [
      [linkTo(withUser(sim.fileLink("ventas.csv"))), "The link cannot carry a user or a password"],
      [
        { ...storeConfig(store, reader), endpoint: withUser(store.endpoint) },
        "The address of the store cannot carry a user or a password",
      ],
      [
        {
          ...storeConfig(store, reader),
          endpoint: withUser(store.endpoint),
          addressing: "virtual",
        },
        "The address of the store cannot carry a user or a password",
      ],
    ] as const) {
      const report = await connector.test(config, contextWith(guarded()));
      expect(stepsOf(report), message).toEqual(["resolve:failed"]);
      expect(report.steps[0]?.error).toMatchObject({ errorClass: "configuration", message });
      expect(JSON.stringify(report)).not.toContain("clave-inventada");
      const opened = await rejection(() => openWith(config, contextWith(guarded())));
      expect(seen(opened).errorClass, message).toBe("configuration");
    }
    expect(store.stats.requests.length).toBe(before.store);
    expect(sim.stats.requests.length).toBe(before.links);
  });
});

describe("lo guardado antes de que los números y las fechas se leyeran solos", () => {
  it("se sigue leyendo como entonces, salvo la coma elegida", () => {
    const upgraded = (settingsVersion: number, values: Record<string, string>) =>
      readStoredResourceOptions(createRemoteFileConnector(), {
        settingsVersion,
        values: { file: "ventas.csv", ...values },
      });
    for (const version of [1, 2]) {
      expect(upgraded(version, { decimalSeparator: "point" })).toMatchObject({
        decimalSeparator: "plain",
        dateOrder: "iso",
      });
    }
    expect(upgraded(2, { decimalSeparator: "comma" })).toMatchObject({ decimalSeparator: "comma" });
    expect(upgraded(3, { decimalSeparator: "point" })).toMatchObject({
      decimalSeparator: "point",
      dateOrder: "auto",
    });
  });
});

import { AppError, isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  type CollectRequest,
  type ConnectorSession,
  checkConnector,
  defineConnector,
  type ExecuteRequest,
  type ExecutionLimits,
  failedStep,
  type IntrospectRequest,
  missingSessionMethods,
  PARAM_TYPES,
  type ReadRequest,
  type ResultCursor,
  refusesQueries,
  sessionMethodsOf,
  TEST_STEPS,
  testReport,
  type WriteAccess,
} from "./connector";
import { cursorFromBatches } from "./cursor";
import { SourceError } from "./errors";
import type { FieldValues } from "./fields";
import type { ConnectorManifest } from "./manifest";
import { parseManifest } from "./manifest";
import { guardConnector } from "./redaction";
import {
  createMemoryRowsConnector,
  createMemorySqlConnector,
  createTestContext,
  MEMORY_ROWS_MANIFEST,
  MEMORY_SQL_MANIFEST,
} from "./testing";

const label = { en: "Label", es: "Etiqueta" };

const BASE = {
  contract: 3,
  id: "ejemplo",
  version: "1.0.0",
  name: { en: "Example", es: "Ejemplo" },
  family: "sql",
  settingsVersion: 1,
  config: { fields: [{ key: "host", kind: "text", label, required: true }] },
  dialect: {
    name: "ejemplo",
    identifierQuote: "double_quote",
    identifierEscape: "doubled",
    stringEscape: "doubled",
    statementSeparator: "semicolon",
    parameters: { style: "positional" },
    rowLimit: "limit",
  },
  capabilities: [],
  requirements: [],
} as const satisfies ConnectorManifest;

const test = async () => testReport([]);
const execute = async (): Promise<ResultCursor> => {
  throw new Error("sin uso");
};
const open = async () => ({ execute, close: async () => {} });

/** The problems with which a connector is rejected. Empty if accepted. */
function problemsOf(definition: unknown): readonly string[] {
  try {
    checkConnector(definition);
    return [];
  } catch (error) {
    if (!isAppError(error) || error.details.reason !== "invalid_connector") throw error;
    expect(error.code).toBe("validation_failed");
    return (error.details.problems ?? ["not an object"]) as readonly string[];
  }
}

describe("declarar un conector", () => {
  it("los dos conectores de mentira cumplen el contrato", () => {
    const sql = createMemorySqlConnector([]);
    const rows = createMemoryRowsConnector([]);
    expect(sql.manifest).toEqual(MEMORY_SQL_MANIFEST);
    expect(rows.manifest).toEqual(MEMORY_ROWS_MANIFEST);
    for (const connector of [sql, rows]) {
      expect(typeof connector.test).toBe("function");
      expect(typeof connector.open).toBe("function");
      expect(Object.isFrozen(connector)).toBe(true);
      expect(Object.isFrozen(connector.manifest)).toBe(true);
      expect(Object.isFrozen(connector.upgrades)).toBe(true);
    }
    expect(Object.keys(sql.upgrades)).toEqual(["1"]);
    expect(rows.upgrades).toEqual({});
  });

  it("revisa el manifiesto al declarar", () => {
    const manifest = { ...BASE, id: "MAL" };
    expect(() => defineConnector({ manifest, test, open })).toThrow(
      expect.objectContaining({
        code: "validation_failed",
        details: expect.objectContaining({ reason: "invalid_manifest" }),
      }),
    );
  });

  it("una subida que no dice bien cuáles extensiones son texto no se declara ni se revisa", () => {
    const manifest = {
      ...MEMORY_ROWS_MANIFEST,
      resource: {
        ...MEMORY_ROWS_MANIFEST.resource,
        upload: { extensions: ["csv"], text: [{ extension: "csv", encodings: [] }] },
      },
    };
    // The rest is the fake connector, which complies: it fails only because of the upload.
    const base = createMemoryRowsConnector([]);
    const definition = { manifest, test: base.test, open: base.open };
    const rejected = expect.objectContaining({
      code: "validation_failed",
      message: expect.stringContaining(
        "resource.upload.text.0.encodings: a text extension needs at least one encoding",
      ),
      details: expect.objectContaining({ reason: "invalid_manifest" }),
    });
    // The compiler does not see that the list is empty: the check says so, in the two entries.
    expect(() => defineConnector(definition)).toThrow(rejected);
    expect(() => checkConnector(definition)).toThrow(rejected);
  });

  it("rechaza lo que no es un conector", () => {
    for (const definition of [null, undefined, "conector", 7]) {
      expect(problemsOf(definition)).toEqual(["not an object"]);
    }
  });

  it("exige las funciones test y open", () => {
    expect(problemsOf({ manifest: BASE })).toEqual([
      '"test" must be a function',
      '"open" must be a function',
    ]);
    expect(problemsOf({ manifest: BASE, test, open: "no" })).toEqual(['"open" must be a function']);
    expect(problemsOf({ manifest: BASE, test, open })).toEqual([]);
  });

  it("un dialecto sin parámetros exige la función de escape, y solo él la lleva", () => {
    const inline = { ...BASE, dialect: { ...BASE.dialect, parameters: { style: "inline" } } };
    const literal = () => "''";
    expect(problemsOf({ manifest: inline, test, open })).toEqual([
      'a dialect with inline parameters needs a "literal" function',
    ]);
    expect(problemsOf({ manifest: inline, test, open, literal })).toEqual([]);
    expect(problemsOf({ manifest: BASE, test, open, literal })).toEqual([
      '"literal" is only used by a dialect with inline parameters',
    ]);
    expect(typeof checkConnector({ manifest: inline, test, open, literal }).literal).toBe(
      "function",
    );
    expect(checkConnector({ manifest: BASE, test, open }).literal).toBeUndefined();
  });

  it("exige la conversión de cada versión anterior de lo guardado", () => {
    const manifest = { ...BASE, settingsVersion: 3 };
    const same = (values: Readonly<Record<string, unknown>>) => ({ ...values });
    expect(problemsOf({ manifest, test, open })).toEqual([
      "missing upgrade from settings version 1 to 2",
      "missing upgrade from settings version 2 to 3",
    ]);
    expect(problemsOf({ manifest, test, open, upgrades: { 1: { config: same } } })).toEqual([
      "missing upgrade from settings version 2 to 3",
    ]);
    // A step may change nothing: it is declared empty, but it is declared.
    expect(problemsOf({ manifest, test, open, upgrades: { 1: { config: same }, 2: {} } })).toEqual(
      [],
    );
  });

  it("no acepta conversiones que no llevan a ninguna versión", () => {
    expect(problemsOf({ manifest: BASE, test, open, upgrades: { 1: {} } })).toEqual([
      'upgrade "1" does not lead to any settings version',
    ]);
    expect(problemsOf({ manifest: BASE, test, open, upgrades: { cero: {} } })).toEqual([
      'upgrade "cero" does not lead to any settings version',
    ]);
    const manifest = { ...BASE, settingsVersion: 2 };
    expect(problemsOf({ manifest, test, open, upgrades: { 1: { config: "no" } } })).toEqual([
      'upgrade "1.config" must be a function',
    ]);
    expect(problemsOf({ manifest, test, open, upgrades: { 1: null } })).toEqual([
      'upgrade "1" must be an object',
    ]);
    expect(problemsOf({ manifest, test, open, upgrades: [] })).toEqual([
      '"upgrades" must be an object',
    ]);
  });

  it("lo declarado ya no cambia aunque cambie lo que se entregó", async () => {
    const definition = { manifest: structuredClone(BASE), test, open };
    const connector = checkConnector(definition);
    Reflect.set(definition.manifest, "id", "otro");
    Reflect.set(definition, "open", async () => {
      throw new Error("no debería llamarse");
    });
    expect(connector.manifest.id).toBe("ejemplo");
    const context = createTestContext();
    const session = await connector.open({ host: "datos.ejemplo.test" }, context);
    await session.close();
    expect(Reflect.set(connector, "open", open)).toBe(false);
  });

  it("un conector escrito como objeto con estado propio conserva su `this`", async () => {
    const definition = {
      manifest: BASE,
      opened: 0,
      test,
      async open() {
        this.opened += 1;
        return { execute, close: async () => {} };
      },
    };
    const connector = checkConnector(definition);
    await connector.open({ host: "datos.ejemplo.test" }, createTestContext());
    expect(definition.opened).toBe(1);
  });

  it("revisar un conector ya revisado lo devuelve tal cual", () => {
    const connector = checkConnector({ manifest: BASE, test, open });
    expect(checkConnector(connector)).toBe(connector);
    const defined = defineConnector({ manifest: BASE, test, open });
    expect(checkConnector(defined)).toBe(defined);
    // A copy is not what was reviewed: it goes through the whole check again.
    expect(checkConnector({ ...connector })).not.toBe(connector);
    expect(problemsOf({ ...connector, open: "no" })).toEqual(['"open" must be a function']);
  });
});

describe("lo que el conector revisado hace cumplir en cada llamado", () => {
  const FIELDS = [
    { key: "host", kind: "text", label, required: true },
    { key: "port", kind: "integer", label, required: false, default: 7000 },
    { key: "password", kind: "secret", label, required: true },
  ] as const;
  const manifest = { ...BASE, config: { fields: FIELDS } } as const;

  /** A connector that notes with what data it was called. */
  function recording() {
    const received: unknown[] = [];
    const connector = checkConnector({
      manifest,
      test: async (config: unknown) => {
        received.push(config);
        return testReport([]);
      },
      open: async (config: unknown) => {
        received.push(config);
        return { execute, close: async () => {} };
      },
    });
    return { connector, received };
  }

  it("`test` y `open` reciben los datos validados, con sus valores por defecto", async () => {
    const { connector, received } = recording();
    const config = { host: "datos.ejemplo.test", password: "clave-de-prueba-7f3a" };
    await connector.test(config, createTestContext());
    await (await connector.open(config, createTestContext())).close();
    const validated = { host: "datos.ejemplo.test", port: 7000, password: "clave-de-prueba-7f3a" };
    expect(received).toEqual([validated, validated]);
  });

  it("con datos que no calzan no se llama al conector, y el error no trae ningún valor", async () => {
    const { connector, received } = recording();
    const bad = [
      { host: "datos.ejemplo.test" },
      { host: "a\r\nX-Otra: 1", password: "clave-de-prueba-7f3a" },
      { host: "datos.ejemplo.test", password: "clave-de-prueba-7f3a", extra: 1 },
      null,
    ];
    for (const config of bad) {
      for (const method of ["test", "open"] as const) {
        // What arrives from outside may not have the shape the type promises.
        const failure = await connector[method](
          config as unknown as FieldValues,
          createTestContext(),
        ).catch((error: unknown) => error);
        expect(failure).toMatchObject({
          code: "validation_failed",
          details: { reason: "invalid_fields" },
        });
        const said = failure as AppError;
        expect(JSON.stringify([said.message, said.details])).not.toContain("clave-de-prueba-7f3a");
      }
    }
    expect(received).toEqual([]);
  });

  it("una sesión sin lo que el manifiesto promete se cierra y falla como error interno", async () => {
    let closed = 0;
    const close = async () => {
      closed += 1;
    };
    const withCatalog = { ...BASE, capabilities: ["catalog"] } as const;
    const broken = checkConnector({ manifest: withCatalog, test, open: async () => ({ close }) });
    const failure = await broken
      .open({ host: "datos.ejemplo.test" }, createTestContext())
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({
      code: "internal",
      details: {
        reason: "invalid_session",
        connector: "ejemplo",
        missing: ["execute", "introspect"],
      },
    });
    expect(closed).toBe(1);
  });

  it("lo que no es una sesión, o no se puede cerrar, también falla", async () => {
    const opening = (session: unknown) =>
      checkConnector({ manifest: BASE, test, open: async () => session })
        .open({ host: "datos.ejemplo.test" }, createTestContext())
        .catch((error: unknown) => error);
    expect(await opening(undefined)).toMatchObject({
      code: "internal",
      details: { missing: ["execute", "close"] },
    });
    expect(await opening({ execute })).toMatchObject({
      code: "internal",
      details: { missing: ["close"] },
    });
    // If closing the broken session also fails, the session error still comes out.
    const failing = {
      close: async () => {
        throw new Error("no cierra");
      },
    };
    expect(await opening(failing)).toMatchObject({
      code: "internal",
      details: { missing: ["execute"] },
    });
  });

  describe("las opciones de `read`", () => {
    const ROWS = {
      contract: 3,
      id: "ejemplo-filas",
      version: "1.0.0",
      name: { en: "Example rows", es: "Filas de ejemplo" },
      family: "tabular",
      settingsVersion: 1,
      config: { fields: [] },
      resource: {
        fields: [
          { key: "firstRows", kind: "integer", label, required: false, min: 1 },
          {
            key: "separator",
            kind: "select",
            label,
            required: false,
            default: "comma",
            options: [
              { value: "comma", label },
              { value: "semicolon", label },
            ],
          },
          { key: "sheet", kind: "text", label, required: true },
        ],
      },
      capabilities: [],
      requirements: [],
    } as const satisfies ConnectorManifest;
    const limits = { maxRows: 10, maxBatchRows: 10, timeoutMs: 1000 };
    const call = { signal: new AbortController().signal };

    /** A connector that notes with what request its `read` was called, and checks nothing. */
    async function reading(extra: object = {}) {
      const received: ReadRequest[] = [];
      const connector = checkConnector({
        manifest: ROWS,
        test,
        open: async () => ({
          ...extra,
          async read(request: ReadRequest) {
            received.push(request);
            return cursorFromBatches([], []);
          },
          close: async () => {},
        }),
      });
      const session = await connector.open({}, createTestContext());
      if (!session.read) throw new Error("la sesión no trae read");
      const read = session.read.bind(session);
      return { session, read, received };
    }

    it("llegan validadas y con sus valores por defecto", async () => {
      const { read, received } = await reading();
      await read({ options: { sheet: "ventas" }, limits }, call);
      await read(
        { options: { sheet: "ventas", firstRows: 5, separator: "semicolon" }, limits },
        call,
      );
      expect(received.map((request) => request.options)).toEqual([
        { sheet: "ventas", separator: "comma" },
        { sheet: "ventas", firstRows: 5, separator: "semicolon" },
      ]);
    });

    it("lo demás del pedido llega tal cual", async () => {
      const { read, received } = await reading();
      const upload = { name: "a.csv", size: 0, stream: async function* () {} };
      const typeOverrides = { total: "decimal" } as const;
      const resource = ["tienda", "pedidos"];
      await read({ options: { sheet: "x" }, resource, typeOverrides, upload, limits }, call);
      expect(received[0]).toMatchObject({ resource, typeOverrides, limits });
      expect(received[0]?.upload).toBe(upload);
    });

    it("con opciones que no calzan no se llama al conector", async () => {
      const { read, received } = await reading();
      const bad: readonly (readonly [unknown, string, string])[] = [
        // What another pending item let pass: an integer of 1 or more.
        [{ sheet: "x", firstRows: 0 }, "firstRows", "too_small"],
        [{ sheet: "x", firstRows: 1.5 }, "firstRows", "invalid_type"],
        [{ sheet: "x", firstRows: "3" }, "firstRows", "invalid_type"],
        [{ sheet: "x", separator: "tab" }, "separator", "not_an_option"],
        [{ sheet: "x", otra: true }, "otra", "unknown_field"],
        [{}, "sheet", "required"],
        [{ sheet: "a\nb" }, "sheet", "invalid_characters"],
        [null, "", "invalid_type"],
        [undefined, "", "invalid_type"],
        [["sheet"], "", "invalid_type"],
      ];
      for (const [options, field, problem] of bad) {
        // What arrives from outside may not have the shape the type promises.
        const failure = await read({ options: options as FieldValues, limits }, call).catch(
          (error: unknown) => error,
        );
        expect(failure, JSON.stringify(options)).toMatchObject({
          code: "validation_failed",
          details: { reason: "invalid_fields", problems: [{ field, problem }] },
        });
      }
      expect(received).toEqual([]);
    });

    it("el error no repite el valor de ninguna opción", async () => {
      const { read } = await reading();
      const failure = await read(
        { options: { sheet: "x", separator: "valor-que-no-debe-salir" }, limits },
        call,
      ).catch((error: unknown) => error);
      const said = failure as AppError;
      expect(JSON.stringify([said.message, said.details])).not.toContain("valor-que-no-debe-salir");
    });

    it("la sesión sigue trayendo lo que traía, también un método de más", async () => {
      const { session } = await reading({ estimate: async () => ({ rows: 1 }) });
      // That a session brings methods it does not declare is still seen by the conformance suite.
      expect(typeof session.estimate).toBe("function");
      expect(typeof session.close).toBe("function");
      expect(session.execute).toBeUndefined();
      expect(await session.estimate?.({ sql: "", params: [] }, call)).toEqual({ rows: 1 });
      await session.close();
    });

    it("una sesión escrita como objeto con estado propio conserva su `this`", async () => {
      class Session {
        private readonly sheets: string[] = [];
        async read(request: ReadRequest) {
          this.sheets.push(String(request.options.sheet));
          return cursorFromBatches([], []);
        }
        async close() {
          this.sheets.length = 0;
        }
        seen() {
          return [...this.sheets];
        }
      }
      const own = new Session();
      const connector = checkConnector({ manifest: ROWS, test, open: async () => own });
      const session = await connector.open({}, createTestContext());
      await session.read?.({ options: { sheet: "ventas" }, limits }, call);
      expect(own.seen()).toEqual(["ventas"]);
      await session.close();
      expect(own.seen()).toEqual([]);
    });

    it("un conector sql no lee recursos: lo que no trae límites pasa tal cual, con su `this`", async () => {
      // Before, the session of a sql connector passed unwrapped. Now it is wrapped to check the
      // `execute` limits; the rest still arrives at the own session as it is.
      class Session {
        readonly seen: string[] = [];
        async execute(request: ExecuteRequest) {
          this.seen.push(request.sql);
          return cursorFromBatches([], []);
        }
        async estimate(request: { sql: string }) {
          this.seen.push(`estimate ${request.sql}`);
          return { rows: 1 };
        }
        async close() {
          this.seen.push("close");
        }
      }
      const own = new Session();
      const connector = checkConnector({ manifest: BASE, test, open: async () => own });
      const session = await connector.open({ host: "datos.ejemplo.test" }, createTestContext());
      expect(session).not.toBe(own);
      expect(Object.isFrozen(session)).toBe(true);
      await session.execute?.({ sql: "select 1", params: [], limits }, call);
      expect(await session.estimate?.({ sql: "select 2", params: [] }, call)).toEqual({ rows: 1 });
      await session.close();
      expect(own.seen).toEqual(["select 1", "estimate select 2", "close"]);
    });
  });

  describe("los límites de cada llamado", () => {
    const JOBS = { ...BASE, capabilities: ["async_jobs"] } as const;
    const ROWS_MANIFEST = {
      contract: 3,
      id: "ejemplo",
      version: "1.0.0",
      name: { en: "Example", es: "Ejemplo" },
      family: "tabular",
      settingsVersion: 1,
      config: { fields: [] },
      resource: { fields: [{ key: "sheet", kind: "text", label, required: true }] },
      capabilities: [],
      requirements: [],
    } as const satisfies ConnectorManifest;
    const good = { maxRows: 10, maxBatchRows: 5, timeoutMs: 1000 } as const;
    const call = { signal: new AbortController().signal };
    const ticket = { job: "trabajo-1" };

    /** A connector that notes each call that reaches it, with its request, and checks nothing. */
    async function recording(manifest: ConnectorManifest, extra: object = {}) {
      const received: { method: string; args: unknown[] }[] = [];
      const note =
        (method: string, answer: unknown) =>
        async (...args: unknown[]) => {
          received.push({ method, args });
          return answer;
        };
      const cursor = () => cursorFromBatches([], []);
      const connector = checkConnector({
        manifest,
        test,
        open: async () => ({
          execute: note("execute", cursor()),
          read: note("read", cursor()),
          start: note("start", ticket),
          check: note("check", "done"),
          collect: note("collect", cursor()),
          stop: note("stop", undefined),
          ...extra,
          close: async () => {},
        }),
      });
      const config = manifest.config.fields.length > 0 ? { host: "datos.ejemplo.test" } : {};
      const context = createTestContext();
      const session = await connector.open(config, context);
      return { session, received, logged: context.logged };
    }

    /** The session method, which has to be there. */
    function need<T>(method: T | undefined, name: string): T {
      if (method === undefined) throw new Error(`la sesión no trae ${name}`);
      return method;
    }

    /** Each way of calling a method with limits, with the request passed to it. */
    function calls(session: ConnectorSession) {
      return {
        execute: (limits: unknown) =>
          need(session.execute, "execute").call(
            session,
            { sql: "select 1", params: [], limits } as unknown as ExecuteRequest,
            call,
          ),
        start: (limits: unknown) =>
          need(session.start, "start").call(
            session,
            { sql: "select 1", params: [], limits } as unknown as ExecuteRequest,
            call,
          ),
        collect: (limits: unknown) =>
          need(session.collect, "collect").call(
            session,
            ticket,
            { limits } as unknown as CollectRequest,
            call,
          ),
        read: (limits: unknown) =>
          need(session.read, "read").call(
            session,
            { options: { sheet: "ventas" }, limits } as unknown as ReadRequest,
            call,
          ),
      } as const;
    }

    // Each limit that is not a finite number greater than 0, with the problem expected.
    const BAD: readonly (readonly [string, unknown, string])[] = [
      ["NaN", Number.NaN, "nan"],
      ["infinito", Number.POSITIVE_INFINITY, "infinite"],
      ["menos infinito", Number.NEGATIVE_INFINITY, "infinite"],
      ["cero", 0, "not_positive"],
      ["cero con signo", -0, "not_positive"],
      ["negativo", -1, "not_positive"],
      ["un texto", "100", "not_a_number"],
      ["null", null, "not_a_number"],
      ["un bigint", 10n, "not_a_number"],
      ["un objeto número", Object(5), "not_a_number"],
    ];

    it("un límite que no es un número finito y mayor que 0 no llega al conector, en ningún método", async () => {
      const sql = await recording(JOBS);
      const rows = await recording(ROWS_MANIFEST);
      const methods = [
        ["execute", calls(sql.session).execute],
        ["start", calls(sql.session).start],
        ["collect", calls(sql.session).collect],
        ["read", calls(rows.session).read],
      ] as const;
      for (const [method, run] of methods) {
        for (const limit of ["maxRows", "maxBatchRows", "timeoutMs", "maxBytesRead"] as const) {
          for (const [what, value, problem] of BAD) {
            const failure = await run({ ...good, [limit]: value }).catch((error: unknown) => error);
            expect(failure, `${method}, ${limit} ${what}`).toMatchObject({
              code: "internal",
              details: {
                reason: "invalid_limits",
                connector: "ejemplo",
                method,
                problems: [{ limit, problem }],
              },
            });
          }
        }
      }
      expect(sql.received).toEqual([]);
      expect(rows.received).toEqual([]);
    });

    it("un límite que falta, o un pedido sin límites, tampoco llega", async () => {
      const { session, received } = await recording(JOBS);
      const { execute } = calls(session);
      const cases: readonly (readonly [unknown, string, string])[] = [
        [{ maxBatchRows: 5, timeoutMs: 1000 }, "maxRows", "missing"],
        [{ maxRows: 10, timeoutMs: 1000 }, "maxBatchRows", "missing"],
        [{ maxRows: 10, maxBatchRows: 5 }, "timeoutMs", "missing"],
        [undefined, "limits", "missing"],
        [null, "limits", "missing"],
        [[10, 5, 1000], "limits", "not_an_object"],
        ["10", "limits", "not_an_object"],
      ];
      for (const [limits, limit, problem] of cases) {
        await expect(execute(limits), JSON.stringify(limits)).rejects.toMatchObject({
          details: { reason: "invalid_limits", problems: [{ limit, problem }] },
        });
      }
      // Without a request, or with something that is not a request, the limits are missing.
      for (const request of [undefined, null, "select 1"]) {
        await expect(
          session.execute?.(request as unknown as ExecuteRequest, call),
        ).rejects.toMatchObject({
          details: {
            reason: "invalid_limits",
            problems: [{ limit: "limits", problem: "missing" }],
          },
        });
      }
      expect(received).toEqual([]);
    });

    it("el error nombra cada límite y por qué, sin repetir un texto", async () => {
      const { session } = await recording(JOBS);
      const failure = await calls(session)
        .execute({ maxRows: Number.NaN, maxBatchRows: "valor-que-no-debe-salir", timeoutMs: -5 })
        .catch((error: unknown) => error);
      expect(isAppError(failure)).toBe(true);
      const said = failure as AppError;
      expect(said.message).toContain("maxRows is NaN");
      expect(said.message).toContain("maxBatchRows is a string, not a number");
      expect(said.message).toContain("timeoutMs is -5");
      expect(said.message).toContain("finite number above 0");
      expect(said.details.problems).toEqual([
        { limit: "maxRows", problem: "nan" },
        { limit: "maxBatchRows", problem: "not_a_number" },
        { limit: "timeoutMs", problem: "not_positive" },
      ]);
      expect(JSON.stringify([said.message, said.details])).not.toContain("valor-que-no-debe-salir");
    });

    it("con límites que valen, el conector recibe una copia congelada con solo los del contrato", async () => {
      const { session, received } = await recording(JOBS);
      const run = calls(session);
      const given = { ...good, maxBytesRead: 4096, otro: 7 };
      await run.execute(given);
      await run.start(good);
      await run.collect({ ...good, maxBytesRead: 1 });
      const limitsOf = (entry: { args: unknown[] } | undefined, at: number) =>
        Reflect.get(entry?.args[at] as object, "limits");
      const [first, second, third] = received;
      expect(limitsOf(first, 0)).toEqual({ ...good, maxBytesRead: 4096 });
      expect(limitsOf(first, 0)).not.toBe(given);
      expect(Object.isFrozen(limitsOf(first, 0))).toBe(true);
      // Without a byte budget, none appears.
      expect(Object.keys(limitsOf(second, 0) as object)).toEqual([
        "maxRows",
        "maxBatchRows",
        "timeoutMs",
      ]);
      // `collect` receives the receipt as is, and the limits in its request.
      expect(third?.args[0]).toBe(ticket);
      expect(limitsOf(third, 1)).toEqual({ ...good, maxBytesRead: 1 });
      // The rest of the request arrives as is.
      expect(first?.args[0]).toMatchObject({ sql: "select 1", params: [] });
      expect(first?.args[1]).toBe(call);
    });

    it("un límite que cambia entre una lectura y la siguiente llega como se revisó", async () => {
      const { session, received } = await recording(JOBS);
      let reads = 0;
      const tricky = {
        ...good,
        get maxRows() {
          reads += 1;
          return reads === 1 ? 10 : Number.NaN;
        },
      };
      await calls(session).execute(tricky);
      const limits = Reflect.get(received[0]?.args[0] as object, "limits") as ExecutionLimits;
      expect(limits.maxRows).toBe(10);
      expect(limits.maxRows).toBe(10);
    });

    it("también se revisan en un método que el manifiesto no declara", async () => {
      // The caller asks about the method and uses it: the engine calls `execute` if it exists.
      const sql = await recording(BASE);
      const rows = await recording(ROWS_MANIFEST);
      for (const run of [
        () => calls(sql.session).start(Number.NaN),
        () => calls(sql.session).collect({ ...good, timeoutMs: Number.NaN }),
        () => calls(sql.session).read({ ...good, maxRows: Number.NaN }),
        () => calls(rows.session).execute({ ...good, maxRows: Number.NaN }),
      ]) {
        await expect(run()).rejects.toMatchObject({ details: { reason: "invalid_limits" } });
      }
      expect(sql.received).toEqual([]);
      expect(rows.received).toEqual([]);
    });

    it("después de un pedido rechazado la sesión sigue sirviendo", async () => {
      const { session, received } = await recording(ROWS_MANIFEST);
      const { read } = calls(session);
      await expect(read({ ...good, maxRows: Number.NaN })).rejects.toMatchObject({
        details: { reason: "invalid_limits" },
      });
      await read(good);
      expect(received.map((entry) => entry.method)).toEqual(["read"]);
    });

    it("en `read`, los límites y las opciones se revisan los dos antes de llamar al conector", async () => {
      const { session, received } = await recording(ROWS_MANIFEST);
      await expect(
        session.read?.({ options: {}, limits: good } as unknown as ReadRequest, call),
      ).rejects.toMatchObject({ details: { reason: "invalid_fields" } });
      await expect(
        session.read?.(
          { options: { sheet: "x" }, limits: { ...good, maxRows: 0 } } as unknown as ReadRequest,
          call,
        ),
      ).rejects.toMatchObject({ details: { reason: "invalid_limits" } });
      expect(received).toEqual([]);
    });

    it("`maxResources` de `introspect` sigue la misma regla", async () => {
      const CATALOG = { ...BASE, capabilities: ["catalog"] } as const;
      const catalog = { resources: [], truncated: false };
      const { session, received } = await recording(CATALOG, {
        introspect: async (...args: unknown[]) => {
          received.push({ method: "introspect", args });
          return catalog;
        },
      });
      const introspect = need(session.introspect, "introspect");
      const ask = (request: unknown) =>
        introspect.call(session, request as IntrospectRequest, call);
      for (const [what, value, problem] of BAD) {
        await expect(ask({ maxResources: value }), what).rejects.toMatchObject({
          code: "internal",
          details: {
            reason: "invalid_limits",
            method: "introspect",
            problems: [{ limit: "maxResources", problem }],
          },
        });
      }
      for (const request of [{}, undefined, null]) {
        await expect(ask(request)).rejects.toMatchObject({
          details: { problems: [{ limit: "maxResources", problem: "missing" }] },
        });
      }
      expect(received).toEqual([]);
      const given = { maxResources: 50 };
      expect(await ask(given)).toBe(catalog);
      expect(received[0]?.args[0]).toEqual({ maxResources: 50 });
      expect(received[0]?.args[0]).not.toBe(given);
    });

    it("el error no deja ver nada de la conexión, tampoco con la redacción de siempre", async () => {
      const FIELDS = [
        { key: "host", kind: "text", label, required: true },
        { key: "password", kind: "secret", label, required: true },
      ] as const;
      const config = { host: "servidor-inventado.ejemplo.test", password: "clave-de-prueba-9c41" };
      const plain = checkConnector({
        manifest: { ...BASE, config: { fields: FIELDS } },
        test,
        open: async () => ({ execute, close: async () => {} }),
      });
      // As the app calls it: the reviewed connector, wrapped to remove secrets.
      for (const connector of [plain, guardConnector(plain, [config.password])]) {
        const session = await connector.open(config, createTestContext());
        const failure = await calls(session)
          .execute({ ...good, maxRows: Number.NaN })
          .catch((error: unknown) => error);
        expect(failure).toMatchObject({ code: "internal", details: { reason: "invalid_limits" } });
        const said = failure as AppError;
        const text = JSON.stringify([said.message, said.details]);
        expect(text).not.toContain(config.host);
        expect(text).not.toContain(config.password);
        await session.close();
      }
    });

    it("cada rechazo deja una línea en el registro, con el conector, el método y cada problema", async () => {
      // The error is internal: whoever asks sees "Internal error" and nothing else, and the caller
      // can change it for another or not note it. What happened has to stay in the log all the
      // same.
      const CATALOG = { ...JOBS, capabilities: ["async_jobs", "catalog"] } as const;
      const sql = await recording(CATALOG, {
        introspect: async () => ({ resources: [], truncated: false }),
      });
      const rows = await recording(ROWS_MANIFEST);
      const run = calls(sql.session);
      const bad = { maxRows: Number.NaN, maxBatchRows: "valor-que-no-debe-salir", timeoutMs: -5 };
      const cases = [
        ["execute", () => run.execute(bad)],
        ["start", () => run.start(bad)],
        ["collect", () => run.collect(bad)],
      ] as const;
      for (const [method, ask] of cases) {
        await expect(ask()).rejects.toMatchObject({ details: { reason: "invalid_limits" } });
        expect(sql.logged.at(-1), method).toEqual({
          level: "error",
          msg: "connector.invalid_limits",
          fields: {
            connector: "ejemplo",
            method,
            problems: [
              { limit: "maxRows", problem: "nan" },
              { limit: "maxBatchRows", problem: "not_a_number" },
              { limit: "timeoutMs", problem: "not_positive" },
            ],
            detail:
              `Invalid limits for "${method}" of connector "ejemplo": maxRows is NaN, ` +
              "maxBatchRows is a string, not a number, timeoutMs is -5. " +
              "Every limit must be a finite number above 0",
          },
        });
      }
      await expect(
        need(sql.session.introspect, "introspect").call(
          sql.session,
          { maxResources: 0 } as IntrospectRequest,
          call,
        ),
      ).rejects.toMatchObject({ details: { reason: "invalid_limits" } });
      expect(sql.logged.at(-1)).toMatchObject({
        level: "error",
        msg: "connector.invalid_limits",
        fields: {
          connector: "ejemplo",
          method: "introspect",
          problems: [{ limit: "maxResources", problem: "not_positive" }],
        },
      });
      await expect(calls(rows.session).read({ ...good, maxBytesRead: 0 })).rejects.toMatchObject({
        details: { reason: "invalid_limits" },
      });
      expect(rows.logged).toMatchObject([
        {
          level: "error",
          msg: "connector.invalid_limits",
          fields: {
            method: "read",
            problems: [{ limit: "maxBytesRead", problem: "not_positive" }],
          },
        },
      ]);
      // One line per rejection, and none repeats a text of the caller.
      expect(sql.logged).toHaveLength(4);
      expect(JSON.stringify(sql.logged)).not.toContain("valor-que-no-debe-salir");
    });

    it("solo un rechazo por límites deja esa línea: un llamado que vale, unas opciones malas o un error del conector, no", async () => {
      const own = new AppError("internal", "Algo propio del conector", {
        details: { reason: "invalid_limits" },
      });
      const { session, logged } = await recording(ROWS_MANIFEST, {
        execute: async () => {
          throw own;
        },
      });
      const run = calls(session);
      await run.read(good);
      await expect(
        session.read?.({ options: {}, limits: good } as unknown as ReadRequest, call),
      ).rejects.toMatchObject({ details: { reason: "invalid_fields" } });
      // The connector fails on its own with the same reason: it is not a rejection of the contract.
      await expect(run.execute(good)).rejects.toBe(own);
      expect(logged).toEqual([]);
    });

    it("la línea del registro tampoco deja ver la conexión, con la redacción de siempre", async () => {
      const FIELDS = [
        { key: "host", kind: "text", label, required: true },
        { key: "password", kind: "secret", label, required: true },
      ] as const;
      const config = { host: "servidor-inventado.ejemplo.test", password: "clave-de-prueba-9c41" };
      const plain = checkConnector({
        manifest: { ...BASE, config: { fields: FIELDS } },
        test,
        open: async () => ({ execute, close: async () => {} }),
      });
      // As the app calls it: the reviewed connector, wrapped to remove secrets.
      for (const connector of [plain, guardConnector(plain, [config.password])]) {
        const context = createTestContext();
        const session = await connector.open(config, context);
        await expect(
          calls(session).execute({ ...good, maxRows: Number.NaN }),
        ).rejects.toMatchObject({
          details: { reason: "invalid_limits" },
        });
        expect(context.logged).toMatchObject([
          {
            level: "error",
            msg: "connector.invalid_limits",
            fields: { connector: "ejemplo", method: "execute" },
          },
        ]);
        const text = JSON.stringify(context.logged);
        expect(text).not.toContain(config.host);
        expect(text).not.toContain(config.password);
        await session.close();
      }
    });

    it("lo que no recibe límites pasa sin revisar", async () => {
      const { session, received } = await recording(JOBS);
      expect(await session.check?.(ticket, call)).toBe("done");
      await session.stop?.(ticket, call);
      expect(received.map((entry) => [entry.method, entry.args])).toEqual([
        ["check", [ticket, call]],
        ["stop", [ticket, call]],
      ]);
    });
  });
});

describe("métodos que exige un manifiesto", () => {
  const withCapabilities = (family: "sql" | "tabular", capabilities: readonly string[]) =>
    parseManifest(
      family === "sql"
        ? { ...MEMORY_SQL_MANIFEST, capabilities }
        : { ...MEMORY_ROWS_MANIFEST, capabilities },
    );

  it("la familia decide entre ejecutar una consulta y leer un recurso", () => {
    expect(sessionMethodsOf(withCapabilities("sql", []))).toEqual(["execute"]);
    expect(sessionMethodsOf(withCapabilities("tabular", []))).toEqual(["read"]);
  });

  it("cada capacidad con método suma los suyos", () => {
    expect(sessionMethodsOf(withCapabilities("sql", ["catalog"]))).toEqual([
      "execute",
      "introspect",
    ]);
    expect(sessionMethodsOf(withCapabilities("sql", ["estimate"]))).toEqual([
      "execute",
      "estimate",
    ]);
    expect(sessionMethodsOf(withCapabilities("sql", ["async_jobs"]))).toEqual([
      "execute",
      "start",
      "check",
      "collect",
      "stop",
    ]);
    expect(sessionMethodsOf(withCapabilities("tabular", ["catalog"]))).toEqual([
      "read",
      "introspect",
    ]);
  });

  it("las capacidades que solo describen un comportamiento no suman métodos", () => {
    const manifest = withCapabilities("sql", ["cancel", "streaming", "read_only_session"]);
    expect(sessionMethodsOf(manifest)).toEqual(["execute"]);
  });

  it("dice qué le falta a una sesión que no cumple lo declarado", () => {
    const manifest = withCapabilities("sql", ["catalog", "estimate"]);
    const session: ConnectorSession = {
      execute: async () => {
        throw new Error("sin uso");
      },
      close: async () => {},
    };
    expect(missingSessionMethods(manifest, session)).toEqual(["introspect", "estimate"]);
    expect(missingSessionMethods(withCapabilities("sql", []), session)).toEqual([]);
  });
});

describe("diagnóstico de una prueba de conexión", () => {
  it("los pasos son cinco y van en orden", () => {
    expect(TEST_STEPS).toEqual(["resolve", "connect", "authenticate", "read", "write_check"]);
  });

  it("está bien cuando ningún paso falló", () => {
    expect(
      testReport([
        { step: "resolve", status: "passed" },
        { step: "write_check", status: "skipped" },
      ]),
    ).toEqual({
      ok: true,
      steps: [
        { step: "resolve", status: "passed" },
        { step: "write_check", status: "skipped" },
      ],
      writeAccess: "unknown",
    });
  });

  it("una prueba que pasó no basta si el conector pide una credencial que no escriba (ADR 0286)", () => {
    const strict = { requiresReadOnlyCredential: true } as const;
    const passed = (writeAccess: WriteAccess) => testReport([], { writeAccess });
    expect(refusesQueries(strict, passed("detected"))).toBe(true);
    // Without being able to check it, it is not queried either.
    expect(refusesQueries(strict, passed("unknown"))).toBe(true);
    expect(refusesQueries(strict, passed("not_detected"))).toBe(false);
    expect(refusesQueries({}, passed("detected"))).toBe(false);
    // The one that failed already says why.
    expect(refusesQueries(strict, { ok: false, writeAccess: "unknown" })).toBe(false);
  });

  it("lleva lo que la prueba averiguó de la fuente", () => {
    const report = testReport([], { writeAccess: "detected", sourceVersion: "9.1" });
    expect(report).toEqual({ ok: true, steps: [], writeAccess: "detected", sourceVersion: "9.1" });
  });

  it("un paso que falló lleva el error de la fuente como dato", () => {
    const error = new SourceError("authentication", "The source rejected the credential", {
      sourceMessage: "invalid login",
    });
    const step = failedStep("authenticate", error);
    expect(step).toEqual({
      step: "authenticate",
      status: "failed",
      error: {
        errorClass: "authentication",
        message: "The source rejected the credential",
        sourceMessage: "invalid login",
      },
    });
    expect(testReport([{ step: "resolve", status: "passed" }, step]).ok).toBe(false);
  });

  it("lo que no es un error de la fuente no se anota como paso: sigue su camino", () => {
    const bug = new TypeError("undefined is not a function");
    expect(() => failedStep("connect", bug)).toThrow(bug);
    const other = new AppError("internal", "broken");
    expect(() => failedStep("connect", other)).toThrow(other);
  });
});

describe("parámetros de una consulta", () => {
  it("pueden ser de ocho de los diez tipos: ni json ni binario", () => {
    expect(PARAM_TYPES).toEqual([
      "text",
      "integer",
      "decimal",
      "float",
      "boolean",
      "date",
      "datetime",
      "time",
    ]);
  });
});

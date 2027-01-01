import { emptyDatasetDefinition } from "@mixto/core";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import { measuredColumns } from "./dataset-api";
import {
  createDatasetClient,
  ERROR_KEYS,
  errorKey,
  PARAMETER_PROBLEMS,
  READ_ONLY_PROBLEMS,
  runFailureDetails,
  TEMPLATE_PROBLEMS,
} from "./dataset-client";

interface Call {
  url: string;
  method: string;
  body: unknown;
}

/** A fake `fetch`: it notes what was asked and answers what it was told. */
function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { impl, calls };
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

const draft = {
  query: "select 1",
  definition: emptyDatasetDefinition(),
  revision: 2,
  baseVersion: null,
  dirty: true,
  publishedChanged: false,
  updatedAt: "2026-11-18T10:00:00.000Z",
};

describe("what publishing would break", () => {
  it("is asked of the draft, or of the version that is named", async () => {
    const nothing = { complete: true, broken: [], readers: [] };
    const { impl, calls } = fakeFetch(() => json(nothing));
    const client = createDatasetClient("lab", impl);
    expect(await client.impact("d1")).toEqual({ ok: true, value: nothing });
    await client.impact("d1", "v 2");
    expect(calls.map((call) => call.url)).toEqual([
      "/api/w/lab/datasets/d1/impact",
      "/api/w/lab/datasets/d1/impact?version=v%202",
    ]);
  });
});

describe("cliente de datasets", () => {
  it("guarda el borrador con PUT y valida lo que vuelve", async () => {
    const { impl, calls } = fakeFetch(() => json(draft));
    const client = createDatasetClient("huerto norte", impl);
    const result = await client.saveDraft("d1", {
      query: "select 1",
      definition: emptyDatasetDefinition(),
      expectedRevision: 1,
    });
    expect(result).toEqual({ ok: true, value: draft });
    expect(calls[0]).toEqual({
      url: "/api/w/huerto%20norte/datasets/d1/draft",
      method: "PUT",
      body: { query: "select 1", definition: emptyDatasetDefinition(), expectedRevision: 1 },
    });
  });

  it("lee y elige la política de caché por su ruta", async () => {
    const settings = {
      own: { kind: "duration", seconds: 900 },
      installation: { kind: "none" },
      effective: { policy: { kind: "duration", seconds: 900 }, source: "dataset" },
    };
    const { impl, calls } = fakeFetch(() => json(settings));
    const client = createDatasetClient("ws", impl);
    expect(await client.cacheSettings("d1")).toEqual({ ok: true, value: settings });
    expect((await client.setCachePolicy("d1", { kind: "duration", seconds: 900 })).ok).toBe(true);
    expect((await client.setCachePolicy("d1", null)).ok).toBe(true);
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["GET", "/api/w/ws/datasets/d1/cache", undefined],
      ["PUT", "/api/w/ws/datasets/d1/cache", { policy: { kind: "duration", seconds: 900 } }],
      ["PUT", "/api/w/ws/datasets/d1/cache", { policy: null }],
    ]);
    // A response that does not match the schema does not pass.
    const bad = createDatasetClient("ws", fakeFetch(() => json({ own: { kind: "siempre" } })).impl);
    expect(await bad.cacheSettings("d1")).toMatchObject({ ok: false, code: "unexpected_response" });
  });

  it("enciende el precalentado y invalida la caché por sus rutas (ADR 0043)", async () => {
    const settings = {
      own: null,
      installation: { kind: "none" },
      effective: { policy: { kind: "none" }, source: "installation" },
      prewarm: { enabled: true, byUserId: "u1", active: true, blocked: [] },
    };
    const { impl, calls } = fakeFetch(({ url }) =>
      url.endsWith("/invalidate")
        ? json({ scope: "dataset", invalidatedAt: "2026-11-19T10:00:00.000Z" })
        : json(settings),
    );
    const client = createDatasetClient("ws", impl);
    expect(await client.setPrewarm("d1", true)).toEqual({ ok: true, value: settings });
    expect(await client.invalidateCache("d1")).toEqual({
      ok: true,
      value: { scope: "dataset", invalidatedAt: "2026-11-19T10:00:00.000Z" },
    });
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["PUT", "/api/w/ws/datasets/d1/cache/prewarm", { enabled: true }],
      ["POST", "/api/w/ws/datasets/d1/cache/invalidate", undefined],
    ]);
  });

  it('enciende y apaga "servir y refrescar" por su ruta, y lee su ficha (ADR 0111)', async () => {
    const settings = {
      own: { kind: "duration", seconds: 60 },
      installation: { kind: "none" },
      effective: { policy: { kind: "duration", seconds: 60 }, source: "dataset" },
      stale: { seconds: 3600, available: true, applies: true, unconfirmedReads: false },
    };
    const { impl, calls } = fakeFetch(() => json(settings));
    const client = createDatasetClient("ws", impl);
    expect(await client.setStale("d1", 3600)).toEqual({ ok: true, value: settings });
    await client.setStale("d1", null);
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["PUT", "/api/w/ws/datasets/d1/cache/stale", { seconds: 3600 }],
      ["PUT", "/api/w/ws/datasets/d1/cache/stale", { seconds: null }],
    ]);
    // An out-of-range cap in the response does not pass the schema.
    const bad = createDatasetClient(
      "ws",
      fakeFetch(() =>
        json({
          ...settings,
          stale: { seconds: 999_999, available: true, applies: true, unconfirmedReads: false },
        }),
      ).impl,
    );
    expect(await bad.cacheSettings("d1")).toMatchObject({ ok: false, code: "unexpected_response" });
  });

  it("publica y vuelve al borrador por las rutas de la versión", async () => {
    const version = {
      id: "v1",
      number: 3,
      note: null,
      author: null,
      createdAt: "2026-11-18T10:00:00.000Z",
      published: true,
      connectorId: null,
      connectorVersion: null,
    };
    const { impl, calls } = fakeFetch((call) =>
      call.url.endsWith("/publish") ? json(version) : json(draft),
    );
    const client = createDatasetClient("ws", impl);
    expect((await client.publish("d1", "v 1")).ok).toBe(true);
    expect((await client.restore("d1", "v 1", true)).ok).toBe(true);
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", "/api/w/ws/datasets/d1/versions/v%201/publish", undefined],
      ["POST", "/api/w/ws/datasets/d1/versions/v%201/restore", { force: true }],
    ]);
  });

  it("compara con las referencias en la dirección", async () => {
    const comparison = {
      identical: true,
      query: { changed: false, lines: null },
      parameters: { added: [], removed: [], changed: [], reordered: false },
      columns: { added: [], removed: [], changed: [], adjusted: [], reordered: false },
    };
    const { impl, calls } = fakeFetch(() => json(comparison));
    const result = await createDatasetClient("ws", impl).compare("d1", "v:abc", "draft");
    expect(result.ok).toBe(true);
    expect(calls[0]?.url).toBe("/api/w/ws/datasets/d1/compare?from=v%3Aabc&to=draft");
  });

  it("un fallo del servidor vuelve como código y motivo, no como excepción", async () => {
    const { impl } = fakeFetch(() =>
      json({ error: { code: "conflict", message: "x", details: { reason: "stale_draft" } } }, 409),
    );
    const result = await createDatasetClient("ws", impl).saveDraft("d1", {
      query: "",
      definition: emptyDatasetDefinition(),
      expectedRevision: 1,
    });
    expect(result).toEqual({ ok: false, status: 409, code: "conflict", reason: "stale_draft" });
    if (!result.ok) expect(errorKey(result)).toBe("stale_draft");
  });

  it("sin red, o con una respuesta que no calza, también vuelve como valor", async () => {
    const offline = createDatasetClient("ws", (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch);
    expect(await offline.load("d1")).toEqual({
      ok: false,
      status: 0,
      code: "network",
      reason: null,
    });

    const odd = createDatasetClient("ws", fakeFetch(() => json({ cualquier: "cosa" })).impl);
    expect(await odd.load("d1")).toMatchObject({ ok: false, code: "unexpected_response" });

    const html = createDatasetClient(
      "ws",
      fakeFetch(() => new Response("<html>", { status: 502 })).impl,
    );
    expect(await html.load("d1")).toMatchObject({
      ok: false,
      status: 502,
      code: "unexpected_response",
    });
  });

  it("ejecutar manda la fuente y los valores a la ruta del motor", async () => {
    const result = {
      columns: [{ name: "n", type: "integer" }],
      rows: [[1]],
      truncated: false,
      origin: "source",
      ageSeconds: null,
      durationMs: 12,
    };
    const { impl, calls } = fakeFetch(() => json(result));
    const response = await createDatasetClient("ws", impl).run({
      datasetId: "d1",
      source: "draft",
      params: { desde: "2026-01-01" },
    });
    expect(response.ok).toBe(true);
    expect(calls[0]).toMatchObject({
      url: "/api/w/ws/queries/run",
      method: "POST",
      body: { datasetId: "d1", source: "draft", params: { desde: "2026-01-01" } },
    });

    const missing = createDatasetClient(
      "ws",
      fakeFetch(() => json({ error: { code: "not_found" } }, 404)).impl,
    );
    const gone = await missing.run({ datasetId: "d1", source: "draft", params: {} });
    expect(gone).toMatchObject({ ok: false, status: 404 });
  });

  it("acepta las columnas como las da la fuente: sin nombre, repetidas o con datos de más", async () => {
    const result = {
      runId: "r1",
      columns: [
        { name: "id", type: "integer", sourceType: "int8", nullable: false },
        { name: "id", type: "integer" },
        { name: "", type: "text" },
      ],
      rows: [[1, 2, "x"]],
      truncated: true,
      origin: "cache",
      ageSeconds: 40,
      durationMs: 3,
    };
    const response = await createDatasetClient("ws", fakeFetch(() => json(result)).impl).run({
      datasetId: "d1",
      source: "published",
      params: {},
    });
    expect(response).toMatchObject({ ok: true });
    if (!response.ok) return;
    expect(response.value.columns).toEqual([
      { name: "id", type: "integer" },
      { name: "id", type: "integer" },
      { name: "", type: "text" },
    ]);
    // An empty name is saved as column_<position> (ADR 0038).
    expect(measuredColumns(response.value.columns, [])?.columns.map((c) => c.name)).toEqual([
      "id",
      "id",
      "column_3",
    ]);
    expect(measuredColumns(response.value.columns, [])?.adjusted).toBe(1);
  });

  it("un rechazo del motor llega con su motivo", async () => {
    const rejected = createDatasetClient(
      "ws",
      fakeFetch(() =>
        json(
          { error: { code: "validation_failed", details: { reason: "invalid_template" } } },
          400,
        ),
      ).impl,
    );
    const response = await rejected.run({ datasetId: "d1", source: "draft", params: {} });
    expect(response).toMatchObject({ ok: false, status: 400, reason: "invalid_template" });
    if (response.ok) return;
    expect(errorKey(response)).toBe("invalid_template");
  });
});

describe("lo que el motor cuenta de un rechazo", () => {
  const rejected = (body: unknown, status: number) =>
    createDatasetClient("ws", fakeFetch(() => json(body, status)).impl).run({
      datasetId: "d1",
      source: "draft",
      params: {},
    });

  it("dónde está cada problema del texto, con línea y columna", async () => {
    const response = await rejected(
      {
        error: {
          code: "validation_failed",
          details: {
            reason: "invalid_template",
            problems: [
              { problem: "unclosed_block", line: 3, column: 14 },
              { problem: "un_problema_nuevo", line: 1, column: 1 },
              { problem: "unknown_parameter", line: "x", column: 2 },
            ],
          },
        },
      },
      400,
    );
    expect(response).toMatchObject({
      ok: false,
      reason: "invalid_template",
      run: {
        template: [
          { problem: "unclosed_block", line: 3, column: 14 },
          { problem: "unknown", line: 1, column: 1 },
        ],
        parameters: [],
      },
    });
  });

  it("qué parámetro falla, sin su valor", async () => {
    const response = await rejected(
      {
        error: {
          code: "validation_failed",
          details: {
            reason: "invalid_parameters",
            problems: [{ parameter: "desde", problem: "required" }],
          },
        },
      },
      400,
    );
    if (response.ok) throw new Error("expected a failure");
    expect(response.run?.parameters).toEqual([{ parameter: "desde", problem: "required" }]);
    expect(errorKey(response)).toBe("invalid_parameters");
  });

  it("lo que encontró el filtro de solo lectura", () => {
    expect(
      runFailureDetails({
        reason: "not_read_only",
        problems: [{ problem: "write_word", word: "delete" }, { problem: "multiple_statements" }],
      })?.readOnly,
    ).toEqual([
      { problem: "write_word", word: "delete" },
      { problem: "multiple_statements", word: null },
    ]);
  });

  it("un error de la fuente: su clase, el tope del motor y el mensaje original", async () => {
    const syntax = await rejected(
      {
        error: {
          code: "source_error",
          details: {
            errorClass: "syntax",
            runId: "r1",
            sourceError: {
              errorClass: "syntax",
              message: "The source could not run the query",
              sourceMessage: 'relation "ventas" does not exist',
              help: { text: { es: "Haz esto.", en: "Do this." }, code: "select 1;" },
            },
          },
        },
      },
      424,
    );
    if (syntax.ok) throw new Error("expected a failure");
    expect(syntax.run).toMatchObject({
      help: { text: { es: "Haz esto.", en: "Do this." }, code: "select 1;" },
      errorClass: "syntax",
      limit: null,
      sourceMessage: 'relation "ventas" does not exist',
    });
    expect(errorKey(syntax)).toBe("source_syntax");

    const slow = await rejected(
      {
        error: {
          code: "source_error",
          details: { errorClass: "timeout", limit: "time", max: 60000, runId: "r2" },
        },
      },
      424,
    );
    if (slow.ok) throw new Error("expected a failure");
    expect(slow.run?.limit).toEqual({ kind: "time", max: 60000 });
    expect(errorKey(slow)).toBe("limit_time");
    expect(
      errorKey({ code: "source_error", reason: null, run: { ...emptyRun, errorClass: "x" } }),
    ).toBe("source_error");
  });

  it("con qué tipo viajó cada parámetro, si la fuente no entendió la consulta", () => {
    const details = runFailureDetails({
      errorClass: "syntax",
      typedParameters: [
        { parameter: "codigo", type: "decimal" },
        { parameter: "dia", type: "date" },
        // A type this screen does not know (a newer engine) breaks nothing.
        { parameter: "otro", type: "geografia" },
        { tipo: "sin nombre" },
        "no es un objeto",
      ],
    });
    expect(details?.typedParameters).toEqual([
      { parameter: "codigo", type: "decimal" },
      { parameter: "dia", type: "date" },
      { parameter: "otro", type: "unknown" },
    ]);
    expect(runFailureDetails({ errorClass: "syntax" })?.typedParameters).toEqual([]);
    expect(
      runFailureDetails({ errorClass: "syntax", typedParameters: "mal" })?.typedParameters,
    ).toEqual([]);
  });

  it("una tabla que la conexión de archivos no tiene sale con su propio motivo, no como la sintaxis", async () => {
    const missing = await rejected(
      {
        error: {
          code: "source_error",
          details: {
            errorClass: "syntax",
            reason: "table_not_in_connection",
            runId: "r4",
            sourceError: {
              errorClass: "syntax",
              message: "The store could not run the query",
              sourceMessage: 'relation "ventas" does not exist',
            },
          },
        },
      },
      424,
    );
    if (missing.ok) throw new Error("expected a failure");
    expect(missing.reason).toBe("table_not_in_connection");
    expect(missing.run?.errorClass).toBe("syntax");
    expect(errorKey(missing)).toBe("table_not_in_connection");
  });

  it("cancelar tiene su texto; sin detalles del motor no se agrega nada", async () => {
    const cancelled = await rejected(
      { error: { code: "conflict", details: { reason: "cancelled", runId: "r3" } } },
      409,
    );
    if (cancelled.ok) throw new Error("expected a failure");
    expect(errorKey(cancelled)).toBe("cancelled");
    expect(cancelled.run).toBeUndefined();
    expect(runFailureDetails("no es un objeto")).toBeUndefined();
  });
});

const emptyRun = {
  template: [],
  parameters: [],
  readOnly: [],
  errorClass: null,
  limit: null,
  sourceMessage: null,
  help: null,
  typedParameters: [],
};

describe("mensajes de error", () => {
  it("el motivo manda sobre el código; lo desconocido es un error inesperado", () => {
    expect(errorKey({ code: "conflict", reason: "stale_draft" })).toBe("stale_draft");
    expect(errorKey({ code: "conflict", reason: null })).toBe("conflict");
    expect(errorKey({ code: "conflict", reason: "otro_motivo" })).toBe("conflict");
    expect(errorKey({ code: "rara", reason: null })).toBe("unexpected");
  });

  it("los rechazos por persona dicen su propio motivo y no el de la conexión (ADR 0114)", () => {
    expect(errorKey({ code: "rate_limited", reason: "person_busy" })).toBe("person_busy");
    expect(errorKey({ code: "rate_limited", reason: "person_jobs_limit" })).toBe(
      "person_jobs_limit",
    );
    // The connection's one still says what it always said.
    expect(errorKey({ code: "rate_limited", reason: "connection_busy" })).toBe("rate_limited");
  });

  it("ningún texto de error se queda sin su clave: no llegaría a la pantalla", () => {
    for (const messages of [es, en]) {
      expect(Object.keys(messages.datasets.errors).sort()).toEqual([...ERROR_KEYS].sort());
    }
  });

  it("cada clave tiene su texto en español y en inglés", () => {
    for (const messages of [es, en]) {
      for (const key of ERROR_KEYS) {
        expect(Object.hasOwn(messages.datasets.errors, key), key).toBe(true);
      }
      const { problems } = messages.datasets;
      for (const key of TEMPLATE_PROBLEMS)
        expect(Object.hasOwn(problems.template, key), key).toBe(true);
      for (const key of PARAMETER_PROBLEMS) {
        expect(Object.hasOwn(problems.parameters, key), key).toBe(true);
      }
      for (const key of READ_ONLY_PROBLEMS)
        expect(Object.hasOwn(problems.readOnly, key), key).toBe(true);
    }
  });
});

describe("consultas largas y cancelar", () => {
  const request = { datasetId: "d1", source: "draft" as const, params: {} };
  const result = {
    runId: "j1",
    columns: [{ name: "n", type: "integer" }],
    rows: [[1]],
    truncated: false,
    origin: "source",
    ageSeconds: null,
    durationMs: 9,
  };

  it("pide la consulta por la cola, pregunta hasta que termina y devuelve lo mismo que ejecutar", async () => {
    const seen: string[] = [];
    let asked = 0;
    const { impl, calls } = fakeFetch((call) => {
      if (call.method === "POST") return json({ jobId: "j1", status: "queued" }, 202);
      asked += 1;
      return json(
        asked < 3
          ? { jobId: "j1", status: "running" }
          : { jobId: "j1", status: "succeeded", result },
      );
    });
    const response = await createDatasetClient("ws", impl).runInBackground(request, {
      pollMs: 1,
      onJob: (id) => seen.push(id),
    });
    expect(response).toMatchObject({ ok: true, value: { rows: [[1]], durationMs: 9 } });
    expect(seen).toEqual(["j1"]);
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "POST /api/w/ws/queries/jobs",
      "GET /api/w/ws/queries/jobs/j1",
      "GET /api/w/ws/queries/jobs/j1",
      "GET /api/w/ws/queries/jobs/j1",
    ]);
    expect(calls[0]?.body).toEqual(request);
  });

  it("una consulta larga que falla o se cancela vuelve como lo haría ejecutar", async () => {
    const run = (job: unknown) =>
      createDatasetClient(
        "ws",
        fakeFetch((call) =>
          call.method === "POST" ? json({ jobId: "j1", status: "queued" }, 202) : json(job),
        ).impl,
      ).runInBackground(request, { pollMs: 1 });

    const timeout = await run({
      jobId: "j1",
      status: "failed",
      error: {
        code: "source_error",
        details: { errorClass: "timeout", limit: "time", max: 900000 },
      },
    });
    if (timeout.ok) throw new Error("expected a failure");
    expect(errorKey(timeout)).toBe("limit_time");

    const lost = await run({
      jobId: "j1",
      status: "failed",
      error: { code: "conflict", details: { reason: "abandoned" } },
    });
    if (lost.ok) throw new Error("expected a failure");
    expect(errorKey(lost)).toBe("abandoned");

    const busy = await run({
      jobId: "j1",
      status: "failed",
      error: { code: "rate_limited", details: { reason: "connection_busy" } },
    });
    if (busy.ok) throw new Error("expected a failure");
    expect(errorKey(busy)).toBe("rate_limited");

    const cancelled = await run({ jobId: "j1", status: "cancelled" });
    if (cancelled.ok) throw new Error("expected a failure");
    expect(cancelled.reason).toBe("cancelled");
    expect(errorKey(cancelled)).toBe("cancelled");
  });

  it("un pedido que la ruta rechaza no queda esperando", async () => {
    const response = await createDatasetClient(
      "ws",
      fakeFetch(() =>
        json({ error: { code: "validation_failed", details: { reason: "not_read_only" } } }, 400),
      ).impl,
    ).runInBackground(request, { pollMs: 1 });
    expect(response).toMatchObject({ ok: false, status: 400, reason: "not_read_only" });
  });

  // Review: leaving the editor does not leave it asking about a long query until it finishes.
  it("dejar de mirar una consulta larga deja de preguntar, sin cancelarla", async () => {
    const controller = new AbortController();
    const { impl, calls } = fakeFetch((call) => {
      if (call.method === "POST") return json({ jobId: "j1", status: "queued" }, 202);
      if (calls.filter((seen) => seen.method === "GET").length >= 2) controller.abort();
      return json({ jobId: "j1", status: "running" });
    });
    const response = await createDatasetClient("ws", impl).runInBackground(request, {
      pollMs: 1,
      signal: controller.signal,
    });
    if (response.ok) throw new Error("expected to stop");
    expect(response.reason).toBe("cancelled");
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "POST /api/w/ws/queries/jobs",
      "GET /api/w/ws/queries/jobs/j1",
      "GET /api/w/ws/queries/jobs/j1",
    ]);
  });

  it("cancelar una consulta larga la pide por su número", async () => {
    const { impl, calls } = fakeFetch(() => json({ jobId: "j 1", status: "running" }));
    await createDatasetClient("ws", impl).cancelJob("j 1");
    expect(calls[0]).toMatchObject({ method: "POST", url: "/api/w/ws/queries/jobs/j%201/cancel" });
  });

  it("cortar la petición de ejecutar vuelve como cancelada, no como falla de la red", async () => {
    const controller = new AbortController();
    const impl = (async (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      })) as typeof fetch;
    const pending = createDatasetClient("ws", impl).run(request, controller.signal);
    controller.abort();
    const response = await pending;
    if (response.ok) throw new Error("expected a failure");
    expect(response.reason).toBe("cancelled");
    expect(errorKey(response)).toBe("cancelled");
  });
});

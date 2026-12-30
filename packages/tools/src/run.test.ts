import { AppError, actorFromMember, createLogger, PAGE_MAX_BYTES } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  defineTool,
  TOOL_MAX_INPUT_BYTES,
  type ToolDefinition,
  type ToolManifest,
} from "./manifest";
import { createToolRegistry } from "./registry";
import { TOOL_MAX_ERROR_BYTES, TOOL_REPLY_NOTICE, toolError } from "./reply";
import {
  runTool,
  type ToolCallEnd,
  type ToolCallStart,
  type ToolCallSubject,
  type ToolHost,
} from "./run";

const manifest: ToolManifest = {
  contract: 1,
  name: "sample",
  title: { es: "Muestra", en: "Sample" },
  description: "Returns a list of numbers. Use it only in the tests of the runner.",
  effect: "read_structure",
  permissions: ["page.view"],
  limits: {
    timeoutMs: 5_000,
    perMinute: 10,
    maxInputBytes: 1_000,
    maxReplyBytes: 2_000,
    maxItems: 100,
  },
  list: { field: "items", holds: "items", more: "Ask for the next page." },
};

const input = z.strictObject({ count: z.int().min(0).describe("How many.").default(3) });
const output = z.strictObject({ items: z.array(z.string()) });
type Run = ToolDefinition<typeof input, typeof output, null>["run"];

const numbers: Run = async ({ count }) => ({
  output: { items: Array.from({ length: count }, (_, i) => `n${i}`) },
  total: count,
});

/** A sample tool with another `run` or another manifest. */
const sample = (run: Run = numbers, change: Partial<ToolManifest> = {}) =>
  defineTool<null>()({ manifest: { ...manifest, ...change }, input, output, run });

const writer = (run: Run) =>
  sample(run, { effect: "write_draft", permissions: ["page.edit"], name: "sample" });

function bench(
  tool: ToolDefinition<z.ZodType, z.ZodType, null>,
  change: Partial<ToolHost<null>> = {},
) {
  const registry = createToolRegistry<null>();
  registry.register(tool);
  const starts: ToolCallStart[] = [];
  const ends: ToolCallEnd[] = [];
  const limited: ToolCallSubject[] = [];
  const lines: string[] = [];
  const host: ToolHost<null> = {
    caller: async () => ({
      actor: actorFromMember({ userId: "user-1", workspaceId: "space-1", role: "editor" }),
      scope: "drafts",
      grantId: "grant-1",
    }),
    services: null,
    journal: {
      limited: async (call) => void limited.push(call),
      start: async (call) => void starts.push(call),
      finish: async (call) => void ends.push(call),
    },
    takeTurn: async () => ({ granted: true }),
    fingerprint: (text) => `huella-${text.length}`,
    signal: new AbortController().signal,
    logger: createLogger({ sink: (line) => void lines.push(line) }),
    ...change,
  };
  return {
    starts,
    ends,
    limited,
    lines,
    call: (value: unknown = {}, name = "sample") => runTool(registry, { name, input: value }, host),
  };
}

const errorOf = async (outcome: ReturnType<typeof runTool>) => {
  const { reply } = await outcome;
  return reply.ok ? null : reply.error;
};

describe("una llamada que sale bien", () => {
  it("responde con la envoltura, marca los datos y queda anotada antes y después", async () => {
    const { call, starts, ends } = bench(sample());
    const outcome = await call({ count: 2 });
    expect(outcome.reply).toEqual({
      ok: true,
      notice: TOOL_REPLY_NOTICE,
      data: { items: ["n0", "n1"] },
      cut: null,
    });
    expect(JSON.parse(outcome.text)).toEqual(outcome.reply);
    expect(starts).toEqual([
      {
        callId: outcome.callId,
        tool: "sample",
        effect: "read_structure",
        userId: "user-1",
        workspaceId: "space-1",
        grantId: "grant-1",
        inputFingerprint: `huella-${'{"count":2}'.length}`,
      },
    ]);
    expect(ends).toEqual([
      {
        callId: outcome.callId,
        outcome: "ok",
        reason: null,
        durationMs: expect.any(Number),
        replyBytes: Buffer.byteLength(outcome.text),
        rows: 0,
        cut: false,
        sources: [],
        uncertain: false,
      },
    ]);
  });

  it("sin entrada vale como un objeto vacío, con los valores por defecto", async () => {
    const { reply } = await bench(sample()).call(undefined);
    expect(reply).toMatchObject({ ok: true, data: { items: ["n0", "n1", "n2"] } });
  });

  it("un documento de página entero cabe en el tope de entrada del contrato", () => {
    expect(TOOL_MAX_INPUT_BYTES).toBeGreaterThan(PAGE_MAX_BYTES);
  });
});

describe("la respuesta nunca pasa de su tope ni se corta en silencio", () => {
  it("acorta la lista por cantidad y dice cuántos hay", async () => {
    const { call, ends } = bench(sample());
    const { reply } = await call({ count: 101 });
    expect(reply).toMatchObject({
      ok: true,
      cut: { list: "items", shown: 100, total: 101, more: "Ask for the next page." },
    });
    expect(ends[0]?.cut).toBe(true);
  });

  it("acorta por tamaño, contando los bytes de cada letra", async () => {
    for (const letter of ["a", "ñ", "𝄞", '"', "\n", "\ud800"]) {
      for (let size = 1; size <= 60; size += 7) {
        const run: Run = async () => ({
          output: { items: Array.from({ length: 90 }, () => letter.repeat(size)) },
          total: 90,
        });
        const { reply, text } = await bench(sample(run)).call();
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(manifest.limits.maxReplyBytes);
        if (!reply.ok) throw new Error("no debía fallar");
        const { items } = output.parse(reply.data);
        expect(items.length).toBeGreaterThan(0);
        // Whole, or with a warning.
        expect(reply.cut?.shown ?? 90).toBe(items.length);
      }
    }
  });

  it("avisa también cuando la herramienta no trajo todo, sepa o no cuánto falta", async () => {
    const partial =
      (total: number | null): Run =>
      async () => ({ output: { items: ["a"] }, total });
    expect((await bench(sample(partial(9))).call()).reply).toMatchObject({
      cut: { shown: 1, total: 9 },
    });
    expect((await bench(sample(partial(null))).call()).reply).toMatchObject({
      cut: { shown: 1, total: null },
    });
  });

  it("si no cabe ni un elemento, es un error con pista", async () => {
    const huge: Run = async () => ({ output: { items: ["x".repeat(5_000)] }, total: 1 });
    expect(await errorOf(bench(sample(huge)).call())).toMatchObject({
      code: "validation_failed",
      reason: "reply_too_large",
      hint: expect.any(String),
    });
  });

  it("sin lista que acortar, una respuesta grande también es un error", async () => {
    const limits = { ...manifest.limits, maxItems: null };
    const huge: Run = async () => ({ output: { items: ["x".repeat(5_000)] } });
    const tool = sample(huge, { list: null, limits });
    expect(await errorOf(bench(tool).call())).toMatchObject({ reason: "reply_too_large" });
  });
});

describe("lo que corta una llamada antes de ejecutarla", () => {
  const never: Run = async () => {
    throw new Error("no debía correr");
  };

  it("quien ya no tiene autorización, leído en cada llamada", async () => {
    let valid = true;
    const { call, starts } = bench(sample(), {
      caller: async () => {
        if (!valid) throw new AppError("unauthenticated", "The key is no longer valid");
        return {
          actor: actorFromMember({ userId: "u", workspaceId: "w", role: "viewer" }),
          scope: "data",
          grantId: "g",
        };
      },
    });
    expect((await call()).reply.ok).toBe(true);
    valid = false;
    expect(await errorOf(call())).toMatchObject({ code: "unauthenticated" });
    // With nobody to note it to: it stays in the log of whoever answers the door.
    expect(starts).toHaveLength(1);
  });

  it("una nota que no se puede escribir: no se hace nada", async () => {
    const journal = {
      limited: () => Promise.resolve(),
      start: () => Promise.reject(new Error("sin base")),
      finish: () => Promise.resolve(),
    };
    const { call, lines } = bench(sample(never), { journal });
    expect(await errorOf(call())).toEqual({
      code: "internal",
      reason: "internal",
      message: "The tool failed. Try again later.",
    });
    expect(lines.join()).toContain("sin base");
    expect(lines.join()).not.toContain("no debía correr");
  });

  it("un límite pasado, también para un nombre que no existe", async () => {
    const seen: unknown[] = [];
    const { call, starts, ends, limited } = bench(sample(never), {
      takeTurn: async ({ tool, perMinute }) => {
        seen.push([tool, perMinute]);
        return { granted: false, retryAfterSeconds: 4.2 };
      },
    });
    const waits = { code: "rate_limited", reason: "too_many_calls", retryAfterSeconds: 5 };
    expect(await errorOf(call())).toMatchObject(waits);
    expect(await errorOf(call({}, "otra"))).toMatchObject(waits);
    expect(seen).toEqual([
      ["sample", 10],
      [null, null],
    ]);
    // It goes to the account. One note per call would let an agent in a loop write without a cap.
    const who = { userId: "user-1", workspaceId: "space-1", grantId: "grant-1" };
    expect(limited).toEqual([
      { tool: "sample", effect: "read_structure", ...who },
      { tool: null, effect: null, ...who },
    ]);
    expect([starts, ends]).toEqual([[], []]);
  });

  it("si la cuenta no se puede escribir, se rechaza igual y queda en el registro", async () => {
    const journal = {
      limited: () => Promise.reject(new Error("sin base")),
      start: () => Promise.resolve(),
      finish: () => Promise.resolve(),
    };
    const takeTurn = async () => ({ granted: false, retryAfterSeconds: 1 }) as const;
    const { call, lines } = bench(sample(never), { journal, takeTurn });
    expect(await errorOf(call())).toMatchObject({ code: "rate_limited" });
    expect(lines.join()).toContain("tool.not_recorded");
  });

  it("un nombre que no existe: sugiere solo lo que se le ofrece", async () => {
    const { call, starts, ends } = bench(sample(never));
    expect(await errorOf(call({}, "sampel"))).toMatchObject({
      code: "not_found",
      reason: "unknown_tool",
      suggestions: ["sample"],
    });
    expect(starts[0]).toMatchObject({ tool: null, effect: null });
    // The name was written by the agent: it is not noted.
    expect(JSON.stringify([starts, ends])).not.toContain("sampel");
    const narrow = bench(writer(never), {
      caller: async () => ({
        actor: actorFromMember({ userId: "u", workspaceId: "w", role: "viewer" }),
        scope: "drafts",
        grantId: null,
      }),
    });
    expect((await errorOf(narrow.call({}, "sampel")))?.suggestions).toBeUndefined();
    expect(await errorOf(narrow.call())).toMatchObject({
      code: "forbidden",
      reason: "missing_permission",
    });
  });

  it("una entrada mala, con la ruta de cada campo y sin repetir su valor", async () => {
    const { call, ends } = bench(sample(never));
    const error = await errorOf(call({ count: "treinta-y-tres", otro: 1 }));
    expect(error).toMatchObject({
      code: "validation_failed",
      reason: "invalid_input",
      problems: [
        { path: "/count", reason: "wrong_type" },
        { path: "/otro", reason: "unknown_key" },
      ],
    });
    expect(JSON.stringify(error)).not.toContain("treinta-y-tres");
    expect(ends[0]).toMatchObject({ outcome: "rejected", reason: "invalid_input" });
    expect(await errorOf(call([]))).toMatchObject({ reason: "invalid_input" });
    expect(await errorOf(call(null))).toMatchObject({ reason: "invalid_input" });
  });

  it("una entrada enorme no llega a validarse", async () => {
    const { call } = bench(sample(never));
    expect(await errorOf(call({ count: "x".repeat(2_000) }))).toMatchObject({
      reason: "input_too_large",
    });
  });
});

describe("una falla no cuenta nada de adentro", () => {
  it("un error cualquiera sale sin detalle, y queda en el registro con su llamada", async () => {
    const { call, lines, ends } = bench(sample(() => Promise.reject(new Error("tabla secreta_1"))));
    const outcome = await call();
    expect(outcome.text).not.toContain("secreta_1");
    expect(outcome.reply).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ callId: outcome.callId, tool: "sample" });
    expect(ends[0]?.outcome).toBe("failed");
  });

  it("tampoco cuenta nada un error de la app que ya venía con su código", async () => {
    const run: Run = async () => {
      throw new AppError("internal", "texto-de-adentro", { details: { reason: "motivo-interno" } });
    };
    expect(await errorOf(bench(sample(run)).call())).toEqual({
      code: "internal",
      reason: "internal",
      message: "The tool failed. Try again later.",
    });
  });

  it("de un rechazo salen solo los campos de la lista", async () => {
    const details = {
      reason: "stale",
      hint: "Read it again.",
      problems: [{ path: "/a", reason: "wrong", params: { n: 1 } }, { field: "b" }, "suelto"],
      latest: "valor-interno",
      sourceMessage: "invalid value: 'dato-de-una-fila'",
    };
    const run: Run = async () => {
      throw new AppError("conflict", "«ventas_de_ana» changed", {
        details,
        cause: new Error("causa"),
      });
    };
    // A service's message and hint may carry a name: the code's fixed text comes out.
    expect(await errorOf(bench(sample(run)).call())).toEqual({
      code: "conflict",
      reason: "stale",
      message: "Its current state does not allow that. Read it again.",
      problems: [{ path: "/a", reason: "wrong", params: { n: 1 } }],
    });
  });

  it("de un rechazo escrito por la herramienta salen su mensaje y su pista", async () => {
    const run: Run = async () => {
      throw toolError("conflict", "The draft changed", { reason: "stale", hint: "Read it again." });
    };
    expect(await errorOf(bench(sample(run)).call())).toEqual({
      code: "conflict",
      reason: "stale",
      message: "The draft changed",
      hint: "Read it again.",
    });
  });

  it("un motivo que no es un código no sale", async () => {
    const run: Run = async () => {
      throw new AppError("not_found", "No", { details: { reason: "no existe ventas_de_ana" } });
    };
    expect(await errorOf(bench(sample(run)).call())).toMatchObject({ reason: "not_found" });
  });

  it("de un error de la fuente sale su clase", async () => {
    const run: Run = async () => {
      throw new AppError("source_error", "Took too long", { details: { errorClass: "timeout" } });
    };
    expect(await errorOf(bench(sample(run)).call())).toMatchObject({
      code: "source_error",
      reason: "timeout",
    });
  });

  it("un rechazo enorme se recorta, ocupe lo que ocupe cada letra", async () => {
    // A control letter takes six bytes in JSON: it is the one that takes most.
    for (const letter of ["a", "ñ", "界", "𝄞", "\u0001"]) {
      for (const size of [100, 50_000]) {
        const long = letter.repeat(size);
        const run: Run = async () => {
          throw toolError("not_found", long, {
            reason: long,
            hint: long,
            suggestions: Array.from({ length: 100 }, () => long),
            problems: Array.from({ length: 100 }, () => ({
              path: long,
              reason: long,
              params: { allowed: [long] },
            })),
          });
        };
        const { text, reply } = await bench(sample(run)).call();
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(TOOL_MAX_ERROR_BYTES);
        expect(reply).toMatchObject({ ok: false, error: { suggestions: { length: 5 } } });
      }
    }
  });

  it("un resultado que no cumple lo que declara no sale", async () => {
    const results: unknown[] = [
      null,
      { output: { items: ["a"], extra: "se-colo" }, total: 1 },
      { output: { items: ["a"] } },
      { output: { items: ["a", "b"] }, total: 1 },
      { output: { items: ["a"] }, total: 1, screen: "sin-declarar" },
      { output: { items: ["a"] }, total: 1, rows: 1 },
    ];
    for (const result of results) {
      const { call, ends } = bench(sample(async () => JSON.parse(JSON.stringify(result))));
      expect(await errorOf(call())).toMatchObject({ code: "internal" });
      expect(ends[0]?.outcome).toBe("failed");
    }
  });

  it("una herramienta de datos dice de dónde salieron y cuántas filas", async () => {
    const limits = { ...manifest.limits, maxItems: null };
    const change: Partial<ToolManifest> = { effect: "read_data", list: null, limits };
    const base = { output: { items: ["perfil"] } };
    const source = { kind: "dataset" as const, id: "ds-1" };
    const cases = [
      { result: base, ok: false },
      { result: { ...base, sources: [source] }, ok: false },
      { result: { ...base, rows: 0 }, ok: false },
      { result: { ...base, rows: 201, sources: [source] }, ok: false },
      { result: { ...base, rows: 3, sources: [source] }, ok: true },
    ];
    for (const { result, ok } of cases) {
      const { call, ends } = bench(sample(async () => result, change));
      expect((await call()).reply.ok).toBe(ok);
      if (ok) expect(ends[0]).toMatchObject({ rows: 3, sources: [source] });
    }
  });

  it("una fuente que no es un identificador conocido no llega a la nota", async () => {
    const limits = { ...manifest.limits, maxItems: null };
    const change: Partial<ToolManifest> = { effect: "read_data", list: null, limits };
    const bad: unknown[] = [
      [{ kind: "lo-que-sea", id: "ds-1" }],
      [{ kind: "dataset", id: { valor: "fila-almendra" } }],
      [{ kind: "dataset", id: "Ana Pérez" }],
      [{ kind: "dataset", id: "a".repeat(101) }],
      Array.from({ length: 201 }, () => ({ kind: "dataset", id: "ds-1" })),
      "ds-1",
    ];
    for (const sources of bad) {
      const result = { output: { items: [] }, rows: 0, sources };
      const { call, ends } = bench(sample(async () => JSON.parse(JSON.stringify(result)), change));
      expect(await errorOf(call())).toMatchObject({ code: "internal" });
      expect(ends[0]).toMatchObject({ outcome: "failed", sources: [] });
    }
    const extra = { kind: "page" as const, id: "pg-1", title: "Ventas de Ana" };
    const { call, ends } = bench(
      sample(async () => ({ output: { items: [] }, rows: 0, sources: [extra] }), change),
    );
    expect((await call()).reply.ok).toBe(true);
    expect(ends[0]?.sources).toEqual([{ kind: "page", id: "pg-1" }]);
  });

  it("de una lista de filas se anotan las que salieron, no las que había", async () => {
    const tool = sample(
      async () => ({
        output: { items: Array.from({ length: 150 }, () => "fila") },
        total: 4_000,
        sources: [{ kind: "dataset", id: "ds-1" }],
      }),
      { effect: "read_data", list: { field: "items", holds: "rows", more: "Use a filter." } },
    );
    const { call, ends } = bench(tool);
    expect((await call()).reply).toMatchObject({ cut: { shown: 100, total: 4_000 } });
    expect(ends[0]).toMatchObject({ rows: 100, cut: true });
  });
});

describe("una respuesta que quien atiende retiene", () => {
  const hold = {
    reason: "agents_off",
    message: "Agent access was turned off while this call was running",
    hint: "Ask an administrator to turn it back on.",
  };

  it("no sale: el agente recibe el motivo, y la nota dice retenida con lo que se leyó", async () => {
    const limits = { ...manifest.limits, maxItems: null };
    const source = { kind: "dataset" as const, id: "ds-1" };
    const read = sample(
      async () => ({ output: { items: ["secreto"] }, rows: 3, sources: [source] }),
      {
        effect: "read_data",
        list: null,
        limits,
      },
    );
    const { call, ends, lines } = bench(read, { holdReply: async () => hold });
    const outcome = await call();
    expect(outcome.text).not.toContain("secreto");
    expect(outcome.screen).toBeNull();
    expect(await errorOf(Promise.resolve(outcome))).toMatchObject({
      code: "forbidden",
      reason: "agents_off",
      hint: hold.hint,
    });
    expect(ends).toEqual([
      expect.objectContaining({
        outcome: "withheld",
        reason: "agents_off",
        rows: 3,
        sources: [source],
        uncertain: false,
      }),
    ]);
    // Noting went well: it is not a failure of the note.
    expect(lines.join("\n")).not.toContain("tool.not_recorded");
  });

  it("una escritura retenida avisa que el borrador pudo quedar guardado", async () => {
    const { call, ends } = bench(writer(numbers), { holdReply: async () => hold });
    const error = await errorOf(call());
    expect(error?.hint).toContain(hold.hint);
    expect(error?.hint).toContain("draft may have been saved");
    expect(ends[0]).toMatchObject({ outcome: "withheld", uncertain: true });
  });

  it("sin retención, o si contesta que no, la respuesta sale como siempre", async () => {
    for (const holdReply of [undefined, async () => null]) {
      const { call, ends } = bench(sample(), holdReply ? { holdReply } : {});
      expect((await call({ count: 1 })).reply.ok).toBe(true);
      expect(ends[0]?.outcome).toBe("ok");
    }
  });
});

describe("una llamada que no termina", () => {
  /** A `run` that warns when it starts and ignores the signal. */
  const stuck = () => {
    let begin = () => {};
    const began = new Promise<void>((resolve) => {
      begin = resolve;
    });
    const run: Run = () => {
      begin();
      return new Promise(() => {});
    };
    return { began, run };
  };

  it("se corta en su plazo aunque la herramienta no haga caso", async () => {
    const { run } = stuck();
    const tool = sample(run, { limits: { ...manifest.limits, timeoutMs: 20 } });
    const { call, ends } = bench(tool);
    expect(await errorOf(call())).toMatchObject({ code: "internal", reason: "timeout" });
    expect(ends[0]).toMatchObject({ outcome: "interrupted", uncertain: false });
  });

  it("se corta si quien pidió se va, y avisa que un borrador pudo quedar guardado", async () => {
    const { began, run } = stuck();
    const gone = new AbortController();
    const { call, ends } = bench(writer(run), { signal: gone.signal });
    const pending = errorOf(call());
    await began;
    gone.abort();
    expect(await pending).toMatchObject({
      reason: "cancelled",
      hint: expect.stringContaining("may have been saved"),
    });
    expect(ends[0]).toMatchObject({ outcome: "interrupted", uncertain: true });
  });

  it("también corta a quien atiende la puerta, antes de ejecutar", async () => {
    const tool = writer(async () => {
      throw new Error("no debía correr");
    });
    const slow = {
      ...tool,
      manifest: { ...tool.manifest, limits: { ...manifest.limits, timeoutMs: 20 } },
    };
    const never = () => new Promise<never>(() => {});
    const waits: Partial<ToolHost<null>>[] = [
      { caller: never },
      { takeTurn: never },
      { journal: { limited: never, start: never, finish: never } },
    ];
    for (const change of waits) {
      const { call, ends, lines } = bench(slow, change);
      const error = await errorOf(call());
      expect(error).toMatchObject({ reason: "timeout" });
      // It did not get to start: there is no draft to review, nor a note to close.
      expect(error?.hint).not.toContain("may have been saved");
      expect(ends).toEqual([]);
      expect(lines.join()).toContain("tool.interrupted_before_start");
    }
  });
});

describe("si no se puede anotar el final", () => {
  const journal = {
    limited: () => Promise.resolve(),
    start: () => Promise.resolve(),
    finish: () => Promise.reject(new Error("sin base")),
  };

  it("los datos no salen", async () => {
    const outcome = await bench(sample(), { journal }).call();
    expect(outcome.reply).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(outcome.text).not.toContain("n0");
  });

  it("una escritura dice que pudo quedar hecha, y un rechazo sale igual", async () => {
    const hint = expect.stringContaining("may have been saved");
    expect(await errorOf(bench(writer(numbers), { journal }).call())).toMatchObject({ hint });
    expect(await errorOf(bench(sample(), { journal }).call({ count: -1 }))).toMatchObject({
      reason: "invalid_input",
    });
  });

  it("una escritura cuya respuesta no cabe no se presenta como un rechazo", async () => {
    const huge: Run = async () => ({ output: { items: ["x".repeat(5_000)] }, total: 1 });
    const { call, ends } = bench(writer(huge));
    expect(await errorOf(call())).toMatchObject({
      code: "internal",
      hint: expect.stringContaining("may have been saved"),
    });
    expect(ends[0]).toMatchObject({ outcome: "failed", uncertain: true });
  });
});

describe("lo que se dibuja en la app", () => {
  it("va aparte: no viaja en el texto para el modelo", async () => {
    const tool = defineTool<null>()({
      manifest,
      input,
      output,
      screen: { kind: "text", schema: z.string() },
      run: async () => ({ output: { items: [] }, total: 0, screen: "solo-para-la-persona" }),
    });
    const outcome = await bench(tool).call();
    expect(outcome.screen).toBe("solo-para-la-persona");
    expect(outcome.text).not.toContain("solo-para-la-persona");
  });
});

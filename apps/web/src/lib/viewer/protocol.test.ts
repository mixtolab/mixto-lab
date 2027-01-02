import { SOURCE_ERROR_CLASSES } from "@mixto/connectors";
import { describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { createDataController } from "./data-controller";
import {
  DATA_IDLE_MS,
  DATA_TOTAL_MS,
  type DataFailure,
  httpDataSource,
  type WidgetDataSource,
} from "./data-source";
import { applyPart, dataView, finishLoading, type PageDataState, startLoading } from "./data-state";
import {
  DATA_SOURCE_CLASSES,
  type DataErrorCause,
  type DataShapeCause,
  encodePart,
  parsePart,
  type WidgetDataPart,
} from "./protocol";

const result = (rows: unknown[][], truncated = false) => ({
  columns: [{ name: "tienda", type: "text" as const, role: "dimension" as const }],
  rows,
  slots: { values: ["tienda"] },
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated,
});
const ok = (widget: string, rows: unknown[][] = [["Norte"]]): WidgetDataPart => ({
  widget,
  status: "ok",
  data: { main: result(rows), extra: {} },
  stale: false,
});

const REQUEST = { protocol: 1 as const, versionId: "v", variables: {}, widgets: ["a", "b"] };

/** A response whose body the test writes, chunk by chunk. */
function response(status = 200) {
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      writer = controller;
    },
  });
  const encoder = new TextEncoder();
  return {
    send: (async () => new Response(body, { status })) as typeof fetch,
    write: (text: string) => writer.enqueue(encoder.encode(text)),
    close: () => writer.close(),
  };
}

describe("el protocolo de datos", () => {
  it("las clases de error de la fuente son las de los conectores, con su texto en es y en", () => {
    expect([...DATA_SOURCE_CLASSES]).toEqual([...SOURCE_ERROR_CLASSES]);
    for (const messages of [es, en]) {
      expect(Object.keys(messages.viewer.sourceErrors).sort()).toEqual(
        [...SOURCE_ERROR_CLASSES].sort(),
      );
    }
  });

  it("cada manera de terminar una petición tiene su texto en es y en", () => {
    const failures: Record<
      DataFailure | DataErrorCause | DataShapeCause | "internal" | "source",
      true
    > = {
      missing: true,
      timeout: true,
      network: true,
      invalid: true,
      stale_page: true,
      forbidden: true,
      failed: true,
      internal: true,
      source: true,
      too_much_data: true,
      saved_copy_missing: true,
      needs_saved_copy: true,
      nothing_kept: true,
      missing_field: true,
      period_split: true,
      detail_not_available: true,
      model_cannot_answer: true,
      source_cannot_group: true,
      query_order_not_kept: true,
      formula_not_in_source: true,
      invalid_formula: true,
      source_changed: true,
    };
    for (const messages of [es, en]) {
      expect(Object.keys(messages.viewer.dataErrors).sort()).toEqual(Object.keys(failures).sort());
    }
  });

  it("una parte va y vuelve por su línea", () => {
    for (const part of [
      ok("a"),
      {
        widget: "a",
        status: "ok",
        data: { main: result([["Norte"]]), extra: {} },
        stale: false,
        notices: ["empty_operands"],
        formulas: [{ field: "margen", text: "[venta] - [costo]" }],
        emptyVariables: ["meta"],
      },
      {
        widget: "a",
        status: "ok",
        data: {
          main: result([["Norte"]]),
          extra: {},
          wholes: { all: result([["12.23"]]), each: null },
        },
        stale: false,
      },
      { widget: "a", status: "forbidden" },
      { widget: "a", status: "error", code: "source_error", sourceClass: "timeout" },
      { widget: "a", status: "error", code: "validation_failed", cause: "too_much_data" },
      { widget: "a", status: "error", code: "conflict", cause: "saved_copy_missing" },
      { widget: "a", status: "error", code: "conflict", cause: "needs_saved_copy" },
      { widget: "a", status: "error", code: "validation_failed", cause: "missing_field" },
      {
        widget: "a",
        status: "error",
        code: "validation_failed",
        cause: "period_split",
        period: "month",
      },
      {
        widget: "a",
        status: "error",
        code: "validation_failed",
        cause: "missing_field",
        field: "temperatura",
      },
      {
        widget: "a",
        status: "error",
        code: "validation_failed",
        shapeCause: "source_cannot_group",
      },
    ] satisfies WidgetDataPart[]) {
      expect(parsePart(encodePart(part))).toEqual(part);
    }
  });

  it("lo que acompaña al dato llega hasta el widget, y mal formado no se lleva el dato", () => {
    const said = {
      notices: ["empty_operands"],
      formulas: [{ field: "margen", text: "[venta] - [costo]" }],
      emptyVariables: ["meta"],
    };
    const ids = new Set(["a"]);
    const view = (part: WidgetDataPart | null) => {
      if (part === null) throw new Error("la parte no se leyó");
      return dataView(applyPart({}, ids, part).a);
    };
    expect(view({ ...ok("a"), ...said })).toMatchObject(said);
    // Without rows it also says why.
    expect(view({ ...ok("a", []), ...said })).toMatchObject({ ...said, instead: "empty" });
    const broken = parsePart(
      JSON.stringify({ ...ok("a"), formulas: [{ field: "margen" }], emptyVariables: "meta" }),
    );
    expect(broken).toEqual(ok("a"));
  });

  it("lo que no es una parte bien formada se rechaza", () => {
    const bad = [
      "no es json",
      "[]",
      '{"status":"ok"}',
      '{"widget":"a","status":"otro"}',
      '{"widget":"a","status":"ok","data":{"main":{"rows":[]},"extra":{}}}',
      JSON.stringify({
        widget: "a",
        status: "ok",
        data: { main: { ...result([]), rows: [1] }, extra: {} },
      }),
      JSON.stringify({
        widget: "a",
        status: "ok",
        data: { main: result([]), extra: {}, wholes: { all: { rows: [] } } },
      }),
    ];
    expect(bad.map(parsePart)).toEqual(bad.map(() => null));
  });
});

describe("la fuente de datos por HTTP", () => {
  it("entrega cada parte cuando llega, sin esperar a las demás, y aguanta cortes y líneas vacías", async () => {
    const answer = response();
    const parts: string[] = [];
    let first!: () => void;
    const arrived = new Promise<void>((resolve) => {
      first = resolve;
    });
    const done = httpDataSource("/datos", { fetch: answer.send }).load(
      REQUEST,
      (part) => {
        parts.push(part.widget);
        first();
      },
      new AbortController().signal,
    );
    const line = encodePart(ok("a"));
    answer.write(line.slice(0, 10));
    answer.write(`${line.slice(10)}\n\n`);
    await arrived;
    expect(parts).toEqual(["a"]);
    // The last line counts even if it does not bring its line break.
    answer.write(encodePart(ok("b")).trimEnd());
    answer.close();
    expect(await done).toBeNull();
    expect(parts).toEqual(["a", "b"]);
  });

  it.each([
    [401, "forbidden"],
    [403, "forbidden"],
    [404, "failed"],
    [409, "stale_page"],
    [500, "failed"],
  ])("un %i termina como %s", async (status, failure) => {
    const send = (async () => new Response("{}", { status })) as typeof fetch;
    const source = httpDataSource("/datos", { fetch: send });
    expect(await source.load(REQUEST, () => {}, new AbortController().signal)).toBe(failure);
  });

  it("al terminar con una respuesta que no es 200 no deja la petición abierta", async () => {
    let sent: AbortSignal | null | undefined;
    const send = (async (_url: unknown, init?: RequestInit) => {
      sent = init?.signal;
      // A body nobody is going to read and that does not close by itself.
      return new Response(new ReadableStream(), { status: 404 });
    }) as typeof fetch;
    const source = httpDataSource("/datos", { fetch: send });
    expect(await source.load(REQUEST, () => {}, new AbortController().signal)).toBe("failed");
    expect(sent?.aborted).toBe(true);
  });

  it("una línea mal formada o demasiado larga corta la lectura", async () => {
    for (const [text, options] of [
      ["basura\n", {}],
      ["x".repeat(100), { maxLineChars: 50 }],
    ] as const) {
      const answer = response();
      const done = httpDataSource("/datos", { fetch: answer.send, ...options }).load(
        REQUEST,
        () => {},
        new AbortController().signal,
      );
      answer.write(text);
      expect(await done).toBe("invalid");
    }
  });

  it("el silencio lo corta el plazo, y una respuesta que nunca termina, el total", async () => {
    // The body never closes: the only way out is for the deadline to release the read.
    vi.useFakeTimers();
    try {
      for (const [options, limit] of [
        [{}, DATA_IDLE_MS],
        [{ idleMs: DATA_TOTAL_MS * 2 }, DATA_TOTAL_MS],
      ] as const) {
        const answer = response();
        const source = httpDataSource("/datos", { fetch: answer.send, ...options });
        let ended: DataFailure | null | undefined;
        const done = source
          .load(REQUEST, () => {}, new AbortController().signal)
          .then((failure) => {
            ended = failure;
          });
        await vi.advanceTimersByTimeAsync(limit - 1);
        expect(ended).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        await done;
        expect(ended).toBe("timeout");
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("al abortar no entrega nada más ni reporta falla", async () => {
    const answer = response();
    const abort = new AbortController();
    const parts: WidgetDataPart[] = [];
    const done = httpDataSource("/datos", { fetch: answer.send }).load(
      REQUEST,
      (part) => parts.push(part),
      abort.signal,
    );
    abort.abort();
    expect(await done).toBeNull();
    expect(parts).toEqual([]);
  });
});

/** A source the test drives: each request stays open until the test finishes it. */
function manualSource() {
  const calls: {
    ids: readonly string[];
    part: (part: WidgetDataPart) => void;
    end: (failure: DataFailure | null) => void;
    signal: AbortSignal;
  }[] = [];
  const source: WidgetDataSource = {
    load(request, onPart, signal) {
      return new Promise((resolve) => {
        calls.push({ ids: request.widgets, part: onPart, end: resolve, signal });
      });
    },
  };
  const call = (i: number) => {
    const found = calls[i];
    if (!found) throw new Error(`no hay petición ${i}`);
    return found;
  };
  return { source, calls, call };
}

const settle = () => new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));

describe("las peticiones de una página abierta", () => {
  function controlled() {
    const manual = manualSource();
    let state: PageDataState = {};
    const controller = createDataController({
      source: manual.source,
      versionId: "v",
      variables: {},
      onChange: (next) => {
        state = next;
      },
    });
    const kinds = () => Object.fromEntries(Object.entries(state).map(([id, s]) => [id, s.kind]));
    return { manual, controller, kinds, state: () => state };
  }

  it("lo que no recibió su parte al cerrarse la respuesta queda en error", async () => {
    const { manual, controller, kinds, state } = controlled();
    controller.request(["a", "b"]);
    manual.call(0).part(ok("a"));
    expect(kinds()).toEqual({ a: "ready", b: "loading" });
    manual.call(0).end(null);
    await settle();
    expect(kinds()).toEqual({ a: "ready", b: "error" });
    expect(state().b).toMatchObject({ reason: "missing" });
  });

  it("dos peticiones a la vez: la vieja no pisa el reintento de un widget", async () => {
    const { manual, controller, kinds, state } = controlled();
    controller.request(["a", "b"]);
    manual.call(0).part({ widget: "a", status: "error", code: "internal" });
    // The first is still open (b did not arrive) while a is retried.
    controller.request(["a"]);
    manual.call(1).part(ok("a", [["nuevo"]]));
    manual.call(0).part({ widget: "a", status: "error", code: "internal" });
    manual.call(0).end("network");
    await settle();
    expect(kinds()).toEqual({ a: "ready", b: "error" });
    const a = state().a;
    expect(a?.kind === "ready" && a.data.main.rows).toEqual([["nuevo"]]);
  });

  it("una parte de un widget que no se pidió se ignora", () => {
    const { manual, controller, kinds } = controlled();
    controller.request(["a"]);
    manual.call(0).part(ok("otro"));
    expect(kinds()).toEqual({ a: "loading" });
  });

  it("al detenerse aborta todo y no cambia nada más", async () => {
    const { manual, controller, kinds } = controlled();
    controller.request(["a"]);
    controller.request(["b"]);
    controller.stop();
    expect(manual.calls.map((c) => c.signal.aborted)).toEqual([true, true]);
    manual.call(0).part(ok("a"));
    manual.call(0).end("network");
    await settle();
    expect(kinds()).toEqual({ a: "loading", b: "loading" });
  });
});

describe("qué estado de D5 se muestra", () => {
  const ready = (rows: unknown[][], truncated = false, stale = false) =>
    dataView({ kind: "ready", data: { main: result(rows, truncated), extra: {} }, stale });

  it("sin filas, sin datos; con filas, se dibuja", () => {
    expect(ready([])).toMatchObject({ instead: "empty", data: null });
    expect(ready([["x"]]).instead).toBeNull();
  });

  it("incompleto y atrasado acompañan al dato", () => {
    expect(ready([["x"]], true, true).beside).toEqual(["truncated", "stale"]);
  });

  it("una forma adicional cortada también se dice", () => {
    const view = dataView({
      kind: "ready",
      data: { main: result([["x"]]), extra: { totals: result([["y"]], true) } },
      stale: false,
    });
    expect(view.beside).toEqual(["truncated"]);
  });

  it("el resultado anterior se queda si la respuesta termina sin el nuevo", () => {
    const requested = new Set(["a"]);
    const state: PageDataState = {
      a: { kind: "ready", data: { main: result([["x"]]), extra: {} }, stale: true },
    };
    expect(finishLoading(state, requested, "timeout")).toEqual(state);
    expect(finishLoading(startLoading({}, ["a"]), requested, "forbidden").a).toEqual({
      kind: "forbidden",
    });
  });
});

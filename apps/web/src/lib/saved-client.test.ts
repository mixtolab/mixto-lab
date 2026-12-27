/** El refresco de un dataset guardado leído por la pantalla, línea por línea (ADR 0269). */
import { describe, expect, it } from "vitest";
import { createDatasetClient, errorKey, type SavedProgressDto } from "./dataset-client";
import type { SavedDatasetDto } from "./saved-api";

const SAVED: SavedDatasetDto = {
  settings: {
    enabled: true,
    maxRows: null,
    maxBytes: null,
    expectedSeconds: null,
    fallback: "source",
  },
  ceilings: { maxRows: 10, maxBytes: 100, workspaceBytes: 1000 },
  workspaceBytesUsed: 10,
  mayChange: true,
  published: true,
  blockers: { parameters: [], variables: [] },
  copy: null,
  refreshing: null,
  failure: null,
};

/** Una respuesta que llega en los trozos que se digan, y si se pide se corta al final. */
function streamed(chunks: readonly string[], cut = false): typeof fetch {
  return async () => {
    const encoder = new TextEncoder();
    let next = 0;
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          const chunk = chunks[next];
          next += 1;
          if (chunk !== undefined) controller.enqueue(encoder.encode(chunk));
          else if (cut) controller.error(new Error("se cortó"));
          else controller.close();
        },
      }),
      { status: 200 },
    );
  };
}
const refresh = async (impl: typeof fetch, signal?: AbortSignal) => {
  const seen: SavedProgressDto[] = [];
  const result = await createDatasetClient("ws", impl).refreshSaved(
    "d1",
    {},
    { signal, onProgress: (progress) => seen.push(progress) },
  );
  return { result, seen };
};
const line = (value: unknown) => `${JSON.stringify(value)}\n`;

describe("leer un refresco", () => {
  it("cuenta el avance aunque una línea llegue partida, y termina con lo guardado", async () => {
    const all =
      line({ type: "progress", phase: "waiting", rows: 0 }) +
      line({ type: "progress", phase: "copying", rows: 7 }) +
      line({ type: "done", saved: SAVED });
    const { result, seen } = await refresh(
      streamed([all.slice(0, 20), all.slice(20, 75), all.slice(75)]),
    );
    expect(seen).toEqual([
      { phase: "waiting", rows: 0 },
      { phase: "copying", rows: 7 },
    ]);
    expect(result).toEqual({ ok: true, value: SAVED });
  });

  it("una falla a la mitad llega con su motivo, y la confirmación de lectura con lo que pide", async () => {
    const failed = await refresh(
      streamed([
        line({ type: "progress", phase: "copying", rows: 7 }),
        line({
          type: "error",
          error: { code: "validation_failed", message: "x", details: { reason: "too_many_rows" } },
          source: null,
        }),
      ]),
    );
    expect(failed.result).toMatchObject({ ok: false, reason: "too_many_rows" });
    if (!failed.result.ok) expect(errorKey(failed.result)).toBe("too_many_rows");

    const asked = await refresh(
      streamed([
        line({
          type: "error",
          error: {
            code: "validation_failed",
            details: {
              reason: "read_confirmation_required",
              estimatedBytesRead: 9,
              confirmReadBytes: 5,
              withheld: false,
            },
          },
        }),
      ]),
    );
    expect(asked.result).toMatchObject({
      ok: false,
      confirm: { estimatedBytesRead: 9, confirmReadBytes: 5, withheld: false },
    });
  });

  it("lo que falla antes de empezar llega igual, con su código HTTP", async () => {
    const { result } = await refresh(
      async () =>
        new Response(
          JSON.stringify({
            error: { code: "conflict", message: "x", details: { reason: "refresh_running" } },
          }),
          { status: 409 },
        ),
    );
    expect(result).toEqual({ ok: false, status: 409, code: "conflict", reason: "refresh_running" });
  });

  it("una respuesta que se corta no pasa por buena, y cortarla uno mismo no es una falla de red", async () => {
    const progress = line({ type: "progress", phase: "copying", rows: 7 });
    expect((await refresh(streamed([progress]))).result).toMatchObject({ code: "network" });
    expect((await refresh(streamed([progress], true))).result).toMatchObject({ code: "network" });
    const stop = new AbortController();
    stop.abort();
    expect((await refresh(streamed([progress], true), stop.signal)).result).toMatchObject({
      reason: "cancelled",
    });
  });
});

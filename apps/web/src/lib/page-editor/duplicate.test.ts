import { describe, expect, it, vi } from "vitest";
import type { PageClient } from "./client";
import { duplicatePage } from "./duplicate";

const taken = {
  ok: false,
  aborted: false,
  code: "conflict",
  reason: "slug_taken",
  details: {},
} as const;

function client(title: string, takenTimes = 0) {
  const sent: { slug: string; document: unknown }[] = [];
  const create = vi.fn(async (body: { slug: string; document: unknown }) => {
    sent.push(body);
    return sent.length > takenTimes ? { ok: true, value: { page: { id: "nueva" } } } : taken;
  });
  return {
    sent,
    client: {
      versions: async () => ({ ok: true, value: [{ id: "v2" }, { id: "v1" }] }),
      version: async (_page: string, id: string) => ({
        ok: true,
        value: { document: { title, note: id } },
      }),
      create,
    } as unknown as Pick<PageClient, "versions" | "version" | "create">,
  };
}

const source = { id: "p", name: "Ventas" };
const copy = { name: "Copia de Ventas", folder: null };

describe("duplicar una página", () => {
  it("copia lo último guardado y el título sigue al nombre", async () => {
    const { client: api, sent } = client("Ventas");
    expect(await duplicatePage(api, source, copy)).toEqual({ ok: true, value: { id: "nueva" } });
    expect(sent).toEqual([
      {
        name: "Copia de Ventas",
        folder: null,
        slug: "copia-de-ventas",
        document: { title: "Copia de Ventas", note: "v2" },
      },
    ]);
  });

  it("un título escrito aparte se copia tal cual", async () => {
    const { client: api, sent } = client("Informe del mes");
    await duplicatePage(api, source, copy);
    expect(sent[0]?.document).toEqual({ title: "Informe del mes", note: "v2" });
  });

  it("con la dirección ocupada prueba la siguiente", async () => {
    const { client: api, sent } = client("Ventas", 2);
    expect((await duplicatePage(api, source, copy)).ok).toBe(true);
    expect(sent.map((s) => s.slug)).toEqual([
      "copia-de-ventas",
      "copia-de-ventas-2",
      "copia-de-ventas-3",
    ]);
  });
});

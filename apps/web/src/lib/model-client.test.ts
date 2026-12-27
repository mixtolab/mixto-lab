import { emptyDataModel, validateDataModel } from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import { createModelClient } from "./model-client";

describe("cliente de modelos", () => {
  it("manda el borrador como un documento que el servidor acepta", async () => {
    let sent: unknown;
    const client = createModelClient("huerto", async (_url, init) => {
      sent = JSON.parse(String(init?.body));
      return new Response("{}", { status: 500 });
    });
    await client.saveDraft("modelo", { document: emptyDataModel(), expectedRevision: 3 });
    const body = sent as { document: unknown; expectedRevision: number };
    expect(body.expectedRevision).toBe(3);
    expect(validateDataModel(body.document)).toEqual(expect.objectContaining({ ok: true }));
  });

  it("de un modelo rechazado dice qué está mal y dónde", async () => {
    const problems = [{ path: "/tables/venta/date/kind", reason: "time_required", params: {} }];
    const client = createModelClient("huerto", async () =>
      Response.json(
        { error: { code: "validation_failed", details: { reason: "invalid_model", problems } } },
        { status: 400 },
      ),
    );
    await expect(
      client.saveDraft("modelo", { document: emptyDataModel(), expectedRevision: 3 }),
    ).resolves.toMatchObject({ ok: false, reason: "invalid_model", problems });
  });
});

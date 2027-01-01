/** What is published of the models a screen shows, asked once and again when it may have changed. */
import { type DataModel, emptyDataModel } from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import type { ApiResult } from "@/lib/dataset-client";
import type { ModelPage } from "./pages";
import { createPublishedModels } from "./published";
import { keyOf } from "./readings";

type Pages = ApiResult<{
  pages: { id: string; name: string; measures: string[] }[];
  complete: boolean;
}>;
const failed = { ok: false, status: 500, code: "internal_error", reason: null } as const;
const page = (name: string) => ({ id: name, name, measures: ["total"] });

/** Each question waits until the test answers it. */
function room() {
  const documents: ((value: ApiResult<DataModel>) => void)[] = [];
  const pages: ((value: Pages) => void)[] = [];
  const models = createPublishedModels({
    published: () => new Promise((resolve) => documents.push(resolve)),
    pages: () => new Promise((resolve) => pages.push(resolve)),
    figures: () => new Promise(() => undefined),
  });
  const settle = () => new Promise((done) => setTimeout(done, 0));
  return { models, documents, pages, settle };
}
const names = (pages: readonly ModelPage[] | undefined) => pages?.map((one) => one.name);

describe("what is published of a model", () => {
  it("is asked once, however many want it, and each thing on its own", async () => {
    const { models, documents, pages, settle } = room();
    models.want("m");
    models.want("m");
    models.wantPages("m");
    models.wantPages("m");
    expect([documents.length, pages.length]).toEqual([1, 1]);
    pages[0]?.({ ok: true, value: { pages: [page("Weekly")], complete: true } });
    documents[0]?.({ ok: true, value: emptyDataModel() });
    await settle();
    expect(names(models.of("m").pages)).toEqual(["Weekly"]);
    expect(models.of("m").document).toEqual(emptyDataModel());
    models.want("m");
    models.wantPages("m");
    expect([documents.length, pages.length]).toEqual([1, 1]);
  });

  it("without an answer, the document says so and no page is made up", async () => {
    const { models, documents, pages, settle } = room();
    models.want("m");
    models.wantPages("m");
    documents[0]?.(failed);
    pages[0]?.(failed);
    await settle();
    expect(models.of("m")).toMatchObject({ document: null, pages: [] });
  });

  it("what was asked before renewing does not count afterwards", async () => {
    const { models, pages, settle } = room();
    models.wantPages("m");
    models.renew();
    models.wantPages("m");
    pages[0]?.({ ok: true, value: { pages: [page("Before")], complete: true } });
    await settle();
    expect(models.of("m").pages).toBeUndefined();
    pages[1]?.({ ok: true, value: { pages: [page("After")], complete: true } });
    await settle();
    expect(names(models.of("m").pages)).toEqual(["After"]);
  });

  it("has what was just published in it, until it is read again", async () => {
    const { models, documents, settle } = room();
    const value = { kind: "aggregate", agg: "count_rows" } as const;
    const rows = { label: "Rows", table: "loans", value };
    // With nothing known of it there is nothing to add it to: it will come with it.
    models.grow("m", { rows });
    expect(models.of("m").document).toBeUndefined();
    models.want("m");
    documents[0]?.({ ok: true, value: emptyDataModel() });
    await settle();
    let heard = 0;
    models.subscribe(() => {
      heard += 1;
    });
    models.grow("m", { rows });
    expect(heard).toBe(1);
    expect(models.of("m").document?.measures).toEqual({ rows });
    models.renew();
    expect(models.of("m").document?.measures).toEqual({ rows });
    models.want("m");
    documents[1]?.({ ok: true, value: emptyDataModel() });
    await settle();
    expect(models.of("m").document?.measures).toEqual({});
  });

  it("stays in sight while it is asked again, and if it cannot be had", async () => {
    const { models, documents, pages, settle } = room();
    const document = emptyDataModel();
    models.want("m");
    models.wantPages("m");
    documents[0]?.({ ok: true, value: document });
    pages[0]?.({ ok: true, value: { pages: [page("Weekly")], complete: true } });
    await settle();
    const before = models.of("m");
    models.renew();
    // Whoever looks at it hears of it, to ask again.
    expect(models.of("m")).not.toBe(before);
    const seen = () => [models.of("m").document, names(models.of("m").pages)];
    expect(seen()).toEqual([document, ["Weekly"]]);
    models.want("m");
    models.wantPages("m");
    expect([documents.length, pages.length]).toEqual([2, 2]);
    documents[1]?.(failed);
    pages[1]?.(failed);
    await settle();
    expect(seen()).toEqual([document, ["Weekly"]]);
  });

  it("one that could not be had is asked again as the first time", async () => {
    const { models, documents, settle } = room();
    models.want("m");
    documents[0]?.(failed);
    await settle();
    models.renew();
    expect(models.of("m").document).toBeUndefined();
    models.want("m");
    documents[1]?.({ ok: true, value: emptyDataModel() });
    await settle();
    expect(models.of("m").document).toEqual(emptyDataModel());
  });

  it("the figures that were known stay until the new ones arrive", async () => {
    const question = { measures: ["total"] };
    const answer = { columns: [], rows: [[5]] };
    const models = createPublishedModels({
      published: async () => failed,
      pages: async () => failed,
      figures: async () => ({ ok: true, value: answer }) as never,
    });
    const asked = { document: emptyDataModel(), question };
    models.of("m").readings.want("list", [asked]);
    await new Promise((done) => setTimeout(done, 0));
    models.renew();
    expect(models.of("m").readings.found().size).toBe(0);
    expect(models.of("m").before.get(keyOf(asked))).toMatchObject({ kind: "ready", answer });
  });
});

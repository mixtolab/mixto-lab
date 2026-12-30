/** Which pages the home shows, and of which widget its first figure is (ADR 0306). */
import { type Actor, OWNER_ROLE, uuidv7 } from "@mixto/core";
import { type Database, page, pageVersion } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { INSTALLED_WIDGETS } from "@/widgets-generated/server";
import { getHomePages, leadOf } from "./home-pages";
import { SAMPLE_CONTENT } from "./sample/content";
import { sampleDates } from "./sample/file";
import { samplePage } from "./sample/page";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";
import { buildWidgetRegistry } from "./widgets";

const widgets = buildWidgetRegistry(INSTALLED_WIDGETS, { testWidgets: false });
const sample = () => samplePage(SAMPLE_CONTENT.es, sampleDates("2031-05-13", 1), uuidv7());
interface Loose {
  variables: Record<string, unknown>;
  widgets: (Record<string, unknown> & { id: string })[];
}
/** The sample with its first indicator changed. */
function withIndicator(change: (widget: Record<string, unknown>) => void): Loose {
  const document = structuredClone(sample()) as unknown as Loose;
  const found = document.widgets.find((one) => one.id === "indicators");
  if (!found) throw new Error("the sample has no indicators");
  change(found);
  return document;
}
/** The sample with how its sales are coming along: the indicators may bring their history. */
const withHistory = () =>
  withIndicator((one) => {
    const data = one.data as { extra: { steps: { shape: object } } };
    const { shape } = data.extra.steps;
    one.data = {
      ...data,
      extra: { trend: { shape, slots: { axis: ["semana"], values: ["venta", "meta"] } } },
    };
  });
/** A filter in the place of the indicators, above every chart and table. */
const FILTER = {
  id: "picker",
  type: "control-select",
  typeVersion: 2,
  title: "Tienda",
  layout: Object.fromEntries(
    ["phone", "tablet", "desktop"].map((size) => [size, { x: 0, y: 1, w: 12, h: 1 }]),
  ),
  options: { allLabel: "Todas" },
  data: {
    dataset: SAMPLE_CONTENT.es.table,
    params: { periodo: { kind: "variable", name: "periodo" } },
    shape: { groupBy: ["tienda"], sort: [{ field: "tienda", direction: "asc" }] },
    slots: { value: ["tienda"] },
  },
};

describe("what shows how a page is", () => {
  const without = (...ids: string[]) => {
    const { widgets: all, ...rest } = structuredClone(sample()) as unknown as Loose;
    return { ...rest, widgets: all.filter((one) => !ids.includes(one.id)) };
  };

  it("its first indicator, with its options, how many figures it has and its history", () => {
    expect(leadOf(withHistory(), widgets)).toEqual({
      figures: {
        widget: "indicators",
        count: 2,
        trend: true,
        period: "periodo",
        options: expect.objectContaining({ indicators: expect.any(Array) }),
      },
      // The history already is its chart.
      drawing: null,
    });
  });

  it("without indicators, the first chart or table with data, never a filter nor a sentence", () => {
    const { widgets: left, ...rest } = without("indicators");
    const lead = leadOf({ ...rest, widgets: [FILTER, ...left] }, widgets);
    expect(lead?.figures).toBeNull();
    expect(lead?.drawing?.widget).toMatchObject({ id: "stores", hasData: true, interactions: [] });
    const said = left.filter((one) => one.type === "findings");
    expect(said).toHaveLength(2);
    expect(leadOf({ ...rest, widgets: [FILTER, ...said] }, widgets)).toBeNull();
  });

  it("the first one is by its place in the page, not by its order in the document", () => {
    const { widgets: all, ...rest } = without("indicators");
    const upside = leadOf({ ...rest, widgets: [...all].reverse() }, widgets);
    expect(upside?.drawing?.widget.id).toBe("stores");
  });

  it("figures without history go with a chart below", () => {
    expect(leadOf(sample(), widgets)).toMatchObject({
      figures: { widget: "indicators", trend: false },
      drawing: { widget: { id: "stores" } },
    });
  });

  it("an indicator that is not seen does not count, nor a broken document", () => {
    const hidden = withIndicator((one) => {
      one.visibleWhen = [{ kind: "variable_in", name: "shown", values: ["yes"] }];
    });
    hidden.variables = { ...hidden.variables, shown: { type: "text", default: "no" } };
    expect(leadOf(hidden, widgets)?.figures).toBeNull();
    hidden.variables = { ...hidden.variables, shown: { type: "text", default: "yes" } };
    expect(leadOf(hidden, widgets)?.figures).toMatchObject({ widget: "indicators" });
    expect(leadOf({ any: "thing" }, widgets)).toBeNull();
  });
});

describe("the pages of the home", () => {
  let t: TestDatabase;
  let db: Database;
  let workspaceId: string;
  let owner: Actor;
  let viewer: Actor;

  beforeAll(async () => {
    t = await createTestDatabase();
    db = t.db;
  });
  afterAll(async () => {
    await t.drop();
  });
  beforeEach(async () => {
    workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-10)}`, "USD");
    const person = async (role: string) => {
      const user = await insertUser(db, `${role}-${uuidv7()}@example.test`, role);
      return addMember(db, workspaceId, user.id, role);
    };
    owner = await person(OWNER_ROLE);
    viewer = await person("viewer");
  });

  /** A page with its versions, the first of them published or none. */
  async function newPage(name: string, { versions = 1, published = true } = {}): Promise<string> {
    const [row] = await db
      .insert(page)
      .values({ workspaceId, name, slug: `p-${uuidv7().slice(-12)}` })
      .returning();
    if (!row) throw new Error("no page");
    const rows = await db
      .insert(pageVersion)
      .values(
        Array.from({ length: versions }, (_, i) => ({
          workspaceId,
          pageId: row.id,
          number: i + 1,
          schemaVersion: sample().schemaVersion,
          document: sample(),
          datasetIds: [],
        })),
      )
      .returning();
    const first = rows.find((one) => one.number === 1);
    if (published && first) {
      await db.update(page).set({ publishedVersionId: first.id }).where(eq(page.id, row.id));
    }
    return row.id;
  }
  const home = (actor: Actor, favorites: string[] = [], limit = 6) =>
    getHomePages({ db, widgets }, actor, workspaceId, new Set(favorites), limit);

  it("the favorites go first, and those with something unpublished have their own list", async () => {
    const a = await newPage("A");
    const b = await newPage("B", { versions: 2 });
    const c = await newPage("C", { published: false });
    const found = await home(owner, [b]);
    expect(found.shown.all[0]).toBe(b);
    expect(new Set(found.shown.all)).toEqual(new Set([a, b, c]));
    expect(new Set(found.shown.unpublished)).toEqual(new Set([b, c]));
    // The figure is that of the published version; without one, there is none.
    expect(new Set(found.leads.keys())).toEqual(new Set([a, b]));
  });

  it("each list is cut on its own, and all the pages are still counted", async () => {
    await newPage("A");
    await newPage("B");
    const draft = await newPage("C", { published: false });
    const found = await home(owner, [], 1);
    expect(found.shown.all).toHaveLength(1);
    expect(found.shown.unpublished).toEqual([draft]);
    expect(found.pages).toHaveLength(3);
  });

  it("whoever only reads sees the published ones, and nothing about what is not", async () => {
    const a = await newPage("A", { versions: 2 });
    await newPage("C", { published: false });
    const found = await home(viewer);
    expect(found.shown).toEqual({ all: [a], unpublished: [] });
    expect([...found.leads.keys()]).toEqual([a]);
  });
});

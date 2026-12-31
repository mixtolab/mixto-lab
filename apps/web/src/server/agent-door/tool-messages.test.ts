/**
 * What the agent tools tell an agent so that it can correct itself, through the door and with real
 * keys: which field failed, which address a page got, why a formula came out empty.
 */
import { createLogger, PAGE_SLUG_MAX_LENGTH, PAGE_TITLE_NAME_MAX_LENGTH } from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSecurityLog } from "../auth/security-log";
import { deletePage } from "../pages";
import type { AgentDoorDeps } from "./door";
import { pageDeps } from "./drafting";
import { buildToolRegistry } from "./registry";
import { connectAgent, ORIGIN, type TestAgent } from "./testing/client";
import { type DataWorld, pageWith, seedData, testShapeRunner } from "./testing/data-world";

const empty = (title: string) => ({
  schemaVersion: 3,
  title,
  datasets: {},
  models: {},
  variables: {},
  widgets: [],
});

type Reply = {
  page: { id: string; slug: string };
  version: { number: number };
  rows: unknown[][];
  notices: { code: string; field: string; variable: string | null }[];
};

let t: TestDatabase;
let world: DataWorld;
let deps: AgentDoorDeps;
let runner: Awaited<ReturnType<typeof testShapeRunner>>;
let agent: TestAgent<Reply>;

beforeAll(async () => {
  t = await createTestDatabase();
  runner = await testShapeRunner();
  world = await seedData(t.db, runner);
  const logger = createLogger({ level: "error", sink: () => {} });
  const { services } = world;
  deps = {
    db: t.db,
    logger,
    registry: buildToolRegistry(),
    widgets: services.widgets,
    connectors: services.connectors,
    query: services.query,
    runner,
    securityLog: createSecurityLog({ logger, timers: false }),
    appOrigin: ORIGIN,
    addressOf: () => null,
    trackAddress: false,
    fingerprintSecret: "un secreto de prueba con largo suficiente",
  };
  agent = await connectAgent<Reply>(deps, t.db, world.own.owner, "drafts");
});

afterAll(async () => {
  await runner?.close();
  await t?.drop();
});

const create = (name: string, more: Record<string, unknown> = {}) =>
  agent.call("create_page", { name, document: empty("Cosechas"), ...more });

describe("a field of a page that the service does not take", () => {
  it.each<[string, Record<string, unknown>, string, string]>([
    ["a name of spaces only", { name: "   " }, "/name", "required"],
    ["a name with a control character", { name: "a\u0007b" }, "/name", "invalid_characters"],
    ["a folder the list cannot hold", { folder: "a\u0000b" }, "/folder", "invalid"],
    ["a note with a null character", { note: "a\u0000b" }, "/note", "invalid_characters"],
  ])("says which one: %s", async (_, input, path, reason) => {
    const reply = await create("Huerto", input);
    expect(reply.error).toMatchObject({
      code: "validation_failed",
      reason: "invalid_fields",
      problems: [{ path, reason }],
    });
    expect(reply.error?.hint).toContain("problems");
  });

  it("says it on a change too", async () => {
    const made = await create("Con nota");
    const reply = await agent.call("change_page", {
      page: made.data.page.id,
      base: 1,
      operations: [{ op: "page.set", path: "/title", value: "Otra" }],
      note: "a\u0000b",
    });
    expect(reply.error).toMatchObject({
      reason: "invalid_fields",
      problems: [{ path: "/note", reason: "invalid_characters" }],
    });
  });
});

describe("the address of a page made from its name", () => {
  it("keeps finding one past twenty pages with the same name", async () => {
    const slugs: string[] = [];
    for (let n = 1; n <= 23; n += 1) {
      const reply = await create("Informe semanal");
      expect(reply.ok, reply.text).toBe(true);
      slugs.push(reply.data.page.slug);
    }
    expect(slugs.slice(0, 2)).toEqual(["informe-semanal", "informe-semanal-2"]);
    expect(slugs.at(-1)).toBe("informe-semanal-23");
    expect(new Set(slugs).size).toBe(23);
  });

  it("gives each of several pages created at once its own", async () => {
    const replies = await Promise.all(Array.from({ length: 6 }, () => create("A la vez")));
    expect(replies.map((reply) => reply.data?.page.slug).sort()).toEqual([
      "a-la-vez",
      "a-la-vez-2",
      "a-la-vez-3",
      "a-la-vez-4",
      "a-la-vez-5",
      "a-la-vez-6",
    ]);
  });

  it("fills the gap a deleted page leaves", async () => {
    const first = await create("Borrable");
    await deletePage(pageDeps(world.services), world.own.owner, {
      workspaceId: world.own.workspaceId,
      pageId: first.data.page.id,
    });
    expect((await create("Borrable")).data.page.slug).toBe("borrable");
  });

  it("fits the longest name, also with a number", async () => {
    const name = "x".repeat(PAGE_TITLE_NAME_MAX_LENGTH);
    const one = await create(name);
    const two = await create(name);
    expect(one.data.page.slug).toBe("x".repeat(PAGE_SLUG_MAX_LENGTH));
    expect(two.data.page.slug).toBe(`${"x".repeat(PAGE_SLUG_MAX_LENGTH - 2)}-2`);
  });

  it("is `page` for a name without letters to use", async () => {
    expect((await create("¿?")).data.page.slug).toBe("page");
  });
});

describe("why a formula of a preview comes out empty", () => {
  const preview = (text: string, variables: Record<string, unknown> = {}) => {
    const parsed = parseFormula(text, {
      kind: "dataset",
      isMeasure: (name) => name === "total",
    });
    if (!parsed.ok) throw new Error(parsed.problem.reason);
    return agent.call(
      "preview_widget_data",
      pageWith(
        world.own.datasetId,
        {
          shape: {
            groupBy: ["parcela"],
            measures: [{ name: "total", agg: "sum", field: "kilos" }],
            calculated: [{ name: "vista", op: "formula", formula: parsed.formula }],
          },
          // The widget declares a comparison; the preview does not include it.
          compare: { against: { kind: "variable", name: "frente_a" } },
          slots: { rows: ["parcela"], values: ["vista"] },
        },
        { frente_a: { type: "comparison", default: { kind: "previous_period" } }, ...variables },
      ),
    );
  };

  it("says that it needs a comparison, which a preview does not include", async () => {
    const reply = await preview("COMPARED([total])");
    expect(reply.ok, reply.text).toBe(true);
    expect(reply.data.notices).toEqual([
      { code: "comparison_required", field: "vista", variable: null },
    ]);
  });

  it("says which variable has nothing chosen", async () => {
    const reply = await preview("[total] * @factor", {
      factor: { type: "number", default: null },
    });
    expect(reply.ok, reply.text).toBe(true);
    expect(reply.data.notices).toEqual([
      { code: "empty_variable", field: "vista", variable: "factor" },
    ]);
  });

  it("says nothing when nothing is missing", async () => {
    const reply = await preview("[total] * 2");
    expect(reply.ok, reply.text).toBe(true);
    expect(reply.data.notices).toEqual([]);
  });
});

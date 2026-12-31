/**
 * What the analyst sends and what it shows (ADR 0300), without a database: the page, its data and
 * the settings are given, everything else is the real thing. With real permissions and a real
 * database, `page-data.test.ts`.
 */
import { type ScriptedEngine, scriptedEngine } from "@mixto/agent";
import type { Database } from "@mixto/db";
import type { WidgetResult } from "@mixto/widgets";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WidgetDataPart } from "@/lib/viewer/protocol";

const given = vi.hoisted(() => ({ parts: [] as unknown[], open: {} as unknown }));
vi.mock("./page-viewer", () => ({ openPageData: async () => given.open }));
vi.mock("./page-data", () => ({
  pageDataProvider: () =>
    async function* () {
      yield* given.parts;
    },
  pagePeriodDates: () => null,
}));
vi.mock("./analyst-settings", () => ({
  openAnalystChoice: async () => ({
    provider: "anthropic",
    model: "model",
    apiKey: "key",
    questionsPerDay: null,
  }),
}));

import { type AnalystDeps, askAnalyst } from "./analyst";

const WORKSPACE = "0197a000-0000-7000-8000-000000000001";
const USER = "0197a000-0000-7000-8000-000000000002";

/** Answers the two reads of the analyst: the turns of the day and the workspace. */
function database(): Database {
  const rows = (fields: object) => {
    const found = "turns" in fields ? [{ turns: 0 }] : [{ timezone: "UTC", weekStart: 1 }];
    const query = Object.assign(Promise.resolve(found), {
      from: () => query,
      where: () => query,
      for: () => query,
    });
    return query;
  };
  const db = {
    select: rows,
    insert: () => ({ values: async () => {} }),
    update: () => ({ set: () => ({ where: async () => {} }) }),
    transaction: (run: (tx: unknown) => unknown) => run(db),
  };
  return db as unknown as Database;
}

const text = (name: string, label: string, masked?: true) => ({
  name,
  type: "text" as const,
  role: "dimension" as const,
  label,
  ...(masked ? { masked } : {}),
});
const amount = {
  name: "amount",
  type: "decimal" as const,
  role: "measure" as const,
  label: "Amount",
  agg: "sum" as const,
};
const result = (
  columns: WidgetResult["columns"],
  rows: WidgetResult["rows"],
  more: Partial<WidgetResult> = {},
): WidgetResult => ({
  columns,
  rows,
  slots: {},
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
  ...more,
});
const ok = (
  widget: string,
  main: WidgetResult,
  more: Partial<Extract<WidgetDataPart, { status: "ok" }>> = {},
): WidgetDataPart => ({ widget, status: "ok", data: { main, extra: {} }, ...more });

interface Filter {
  readonly name: string;
  readonly type: string;
  readonly value: unknown;
}

function page(parts: WidgetDataPart[], filters: Filter[] = [], widgets: object[] = []) {
  const known = parts.map((part) => ({ id: part.widget, title: part.widget, type: "table" }));
  const all = [
    ...known.map((one) => ({ ...one, ...widgets.find((w) => "id" in w && w.id === one.id) })),
  ];
  given.parts = parts;
  given.open = {
    page: {
      name: "Sales",
      document: { variables: {} },
      variables: Object.fromEntries(filters.map((f) => [f.name, f.value])),
      view: { variables: filters.map(({ name, type }) => ({ name, type, label: `The ${name}` })) },
      dataWidgets: all,
    },
    widgets: all,
  };
}

function ask(engine: ScriptedEngine, question?: string, locale = "en-US") {
  const deps = {
    page: { db: database() },
    query: {},
    box: {},
    engineFor: () => engine,
    parallel: 1,
    registerDenied: () => {},
    environment: { locale, timeZone: "UTC" },
    screen: async () => ({ language: "en", reasonText: (reason: string) => reason }),
  } as unknown as AnalystDeps;
  return askAnalyst(
    deps,
    {
      userId: USER,
      workspaceId: WORKSPACE,
      role: "viewer",
      permissions: ["page.view", "agent.use"],
    },
    { workspaceId: WORKSPACE, pageId: WORKSPACE },
    { data: { versionId: WORKSPACE, widgets: [] }, question },
  );
}

/** What left, with the answer. */
async function sent(engine = scriptedEngine("Fine.")) {
  const answer = await ask(engine);
  return { answer, message: engine.requests[0]?.message ?? "" };
}

beforeEach(() => page([]));

it("reads the dates in the screen language and the figures in the workspace format", async () => {
  const month = { name: "month", type: "date", label: "Month", role: "dimension" } as const;
  const table = result([month, amount], [["2026-12-26", "1234.5"]]);
  page([ok("w", table)]);
  const engine = scriptedEngine("Fine.");
  await ask(engine, undefined, "en-IN");
  expect(engine.requests[0]?.message).toContain("26 Dec 2026 | 1,234.5");
  // France says its month with a word: the analyst reads it in English.
  await ask(engine, undefined, "fr-FR");
  expect(engine.requests[1]?.message).toContain("Dec 26, 2026 | 1");
});

describe("the value of a filter leaves only if its column does", () => {
  const NAME = "Ana Example";
  const total = ok("total", result([amount], [["5"]]));
  const writes = (id: string, from?: string) => ({
    id,
    interactions: [
      {
        on: "change",
        action: "set_variable",
        variable: "customer",
        ...(from ? { from: { kind: "point", field: from } } : {}),
      },
    ],
  });
  const chosen: Filter[] = [{ name: "customer", type: "choice", value: NAME }];
  const list = (masked?: true) =>
    ok(
      "list",
      result([text("customer", "Customer", masked)], [[masked ? null : NAME], ["Other"]], {
        slots: { value: ["customer"] },
      }),
    );

  it("goes when the analyst already read it in the column of its control", async () => {
    page([list(), total], chosen, [writes("list")]);
    expect((await sent()).message).toContain(`FILTER The customer: ${NAME}`);
  });

  it("does not go when that column is sensitive", async () => {
    page([list(true), total], chosen, [writes("list")]);
    const { message, answer } = await sent();
    expect(message).not.toContain(NAME);
    expect(message).toContain("FILTER The customer: (in use; its value is not given to you)");
    expect(answer.unread).toBe(1);
  });

  it("does not go when it is chosen by a click on a sensitive column", async () => {
    const table = ok("table", result([text("customer", "Customer", true), amount], [[null, "5"]]));
    page([table], chosen, [writes("table", "customer")]);
    expect((await sent()).message).not.toContain(NAME);
  });

  it("does not go when its connection gives agents nothing, or one of its two columns is sensitive", async () => {
    page([{ widget: "list", status: "forbidden" }, total], chosen, [writes("list")]);
    expect((await sent()).message).not.toContain(NAME);

    const other = ok("other", result([text("customer", "Customer", true), amount], [[null, "5"]]));
    page([list(), other], chosen, [writes("list"), writes("other", "customer")]);
    // The list itself may be read; the filter line is what must not say it.
    expect((await sent()).message).not.toContain(`The customer: ${NAME}`);
  });

  it("does not go when nobody can say where it comes from", async () => {
    // Typed or arrived in the address, with no control on the page.
    page([list(), total], chosen);
    expect((await sent()).message).not.toContain("The customer: Ana");
    // It has a control, but it is not one of the values the analyst read.
    page(
      [list(), total],
      [{ name: "customer", type: "list", value: ["Other", "Someone Else"] }],
      [writes("list")],
    );
    const { message } = await sent();
    expect(message).not.toContain("Someone Else");
    expect(message).toContain("FILTER The customer: (in use");
  });
});

describe("what is shown is never half a figure", () => {
  // The figure falls exactly where the room of the panel ends.
  const lead = "The month moved a lot. ".repeat(25);
  const long = `${lead}By then the sales were 1,234,567 in all.`;

  it("cuts a long answer and a long finding between sentences, and says so", async () => {
    page([ok("total", result([amount], [["1234567"]]))]);
    for (const question of ["How much?", undefined]) {
      const answer = await ask(scriptedEngine(long), question);
      expect(answer.lines).toEqual([lead.trim()]);
      expect(answer.shortened).toBe(true);
    }
  });

  it("drops the sentence the model could not finish", async () => {
    page([ok("total", result([amount], [["1"], ["1234567"]]))]);
    const engine: ScriptedEngine = {
      requests: [],
      complete: async () => ({
        text: "It went well. Sales were 1",
        complete: false,
        usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
      }),
    };
    expect(await ask(engine, "How much?")).toMatchObject({
      lines: ["It went well."],
      shortened: true,
    });
  });

  it("does not say it when everything fits", async () => {
    page([ok("total", result([amount], [["1234567"]]))]);
    const answer = await ask(scriptedEngine("Sales were 1,234,567."), "How much?");
    expect(answer).toMatchObject({ lines: ["Sales were 1,234,567."], shortened: false });
  });
});

describe("what is missing is said", () => {
  const stores = [text("store", "Store"), amount];

  it("to the model and to the person, when the connection does not give small groups", async () => {
    page([
      ok("stores", result(stores, [["A", "5"]]), {
        withheld: { main: { groups: 2, values: 1, rest: true }, extra: {} },
      }),
    ]);
    const { message, answer } = await sent();
    expect(message).toContain("(2 more rows exist and are not given to you");
    expect(message).toContain("(1 figures exist and are not given to you");
    expect(message).toContain("(the total of the others is not given to you)");
    expect(answer.unread).toBe(1);
  });

  it("also when none of the groups of a table is given", async () => {
    page([
      ok("total", result([amount], [["5"]])),
      ok("stores", result(stores, []), {
        withheld: { main: { groups: 3, values: 0, rest: false }, extra: {} },
      }),
    ]);
    expect((await sent()).message).toContain("## stores\nStore | Amount\n(3 more rows exist");
  });

  it("tells the first ones apart from all, and names the row of the others", async () => {
    const rows = [
      ["A", "5"],
      ["B", "4"],
      [null, "900"],
    ];
    page([ok("stores", result(stores, rows, { restRow: 2, rowsBeforeLimit: 200 }))]);
    const { message, answer } = await sent();
    expect(message).toContain("(all the others together) | 900");
    expect(message).toContain("(only the first 2 of 200 rows;");
    // The screen shows the same ones: the person misses nothing.
    expect(answer).toMatchObject({ unread: 0, cut: false });
  });

  it("does not write a sensitive column as if it were empty", async () => {
    page([ok("stores", result([text("store", "Store", true), amount], [[null, "5"]]))]);
    expect((await sent()).message).toContain("(not given to you) | 5");
  });

  it("adds nothing when everything was given", async () => {
    page([ok("stores", result(stores, [["A", "5"]]))]);
    const { message, answer } = await sent();
    expect(message).toContain("## stores\nStore | Amount\nA | 5\n</data>");
    expect(answer).toMatchObject({ unread: 0, cut: false, shortened: false });
  });
});

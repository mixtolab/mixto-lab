/** What a table needs: the words of a name are never cut because of a figure or of a head. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { linesOf, needs, planned, widthOf } from "./columns";
import { readListOptions } from "./options";
import { letterOf } from "./room";
import { type Given, roomOf, saying } from "./testing";

const { letters } = roomOf(400, 300);
const columnsOf = (given: Given, options: Readonly<Record<string, unknown>> = {}) => {
  const { reading, say } = saying(given, options);
  return planned(readListOptions(options).columns, reading.parts, say, letters, 4);
};
const GIVEN: Given = {
  compared: true,
  rows: [
    ["Central", 4_125, 3_593],
    ["Mobile", 940, 933],
  ],
};

describe("the columns of a table", () => {
  it("go out one by one, and before one of them goes out its head leaves without its dates", () => {
    const ways = columnsOf(GIVEN).map((columns) =>
      columns.map(({ key, head, joins }) => (joins ? key : `${key}: ${head}`)),
    );
    expect(ways).toEqual([
      ["value: Feb", "share: Of the total", "change: vs Jan", "percent"],
      ["value: Current", "share: Of the total", "change: vs previous", "percent"],
      ["value: Feb", "share: Of the total", "change: vs Jan"],
      ["value: Current", "share: Of the total", "change: vs previous"],
      ["value: Feb", "change: vs Jan"],
      ["value: Current", "change: vs previous"],
      ["value: Feb"],
      ["value: Current"],
    ]);
  });

  it("keep the name somebody gave them, however long it is", () => {
    const named = columnsOf(GIVEN, { nowName: "The month that just ended", comparedName: "Goal" });
    expect(new Set(named.map(([first]) => first?.head))).toEqual(
      new Set(["The month that just ended"]),
    );
    expect(named).toHaveLength(4);
  });

  it("are as wide as their head when it is longer, and two under one head share it", () => {
    const [full] = columnsOf(GIVEN, { comparedName: "The plan that was approved in March" });
    const head = letters.caption.widthOf("vs The plan that was approved in March ↓");
    const both = full?.slice(2) ?? [];
    expect(both.map(({ joins }) => joins)).toEqual([false, true]);
    expect(widthOf(both, 4) - 10).toBeGreaterThanOrEqual(head);
    expect(widthOf(both, 4) - 10).toBeLessThan(head + 2);
  });
});

it("the columns of another table go out in the order it says, and only its own are sorted", () => {
  const say = {
    head: (key: "age" | "wait") => (key === "age" ? "Age" : "Wait"),
    brief: (key: "age" | "wait") => key,
    cell: (key: "age" | "wait", one: { readonly age: string; readonly wait: string }) => ({
      text: one[key],
      tone: "plain" as const,
      word: null,
    }),
  };
  const ways = (spared: readonly string[], sorted: readonly string[]) =>
    planned(
      [
        { says: "age", name: "" },
        { says: "wait", name: "" },
      ],
      [{ age: "7", wait: "3" }],
      say,
      letters,
      4,
      spared,
      sorted,
    );
  const last = (spared: readonly string[]) =>
    ways(spared, [])
      .filter((columns) => columns.length === 1)
      .map(([only]) => only?.key)[0];
  expect(last(["age"])).toBe("wait");
  expect(last(["wait"])).toBe("age");
  const wide = (sorted: readonly string[]) => ways([], sorted)[0]?.map(({ width }) => width) ?? [];
  expect(wide(["age"])[0]).toBeGreaterThan(wide([])[0] ?? 0);
  expect(wide(["age"])[1]).toBe(wide([])[1]);
});

describe("the room of a name", () => {
  const { row } = letters;
  it("is that of all of it in one line, and in two that of the best place to break it", () => {
    const name = "Library of the harbour";
    expect(needs(name, 1, row)).toBeGreaterThanOrEqual(row.widthOf(name));
    const two = needs(name, 2, row);
    expect(two).toBeGreaterThanOrEqual(row.widthOf("the harbour"));
    expect(two).toBeLessThan(row.widthOf("the harbour") + 4);
    expect(linesOf(name, two, row)).toBe(2);
  });

  it("does not break a word: one alone needs the same in one line and in two", () => {
    expect(needs("Hydroelectric", 2, row)).toBe(needs("Hydroelectric", 1, row));
  });
});

describe("the letter of the theme", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("measures a figure as the page writes it, and the rest with a pen", () => {
    // A pen that gives 5 px to each letter, and would give 5 px to a figure too.
    const pen = { font: "", measureText: (text: string) => ({ width: 5 * text.length }) };
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => pen }) });
    vi.stubGlobal("getComputedStyle", () => ({
      fontSize: "14px",
      lineHeight: "20px",
      letterSpacing: "-0.5px",
    }));
    const sample = { getBoundingClientRect: () => ({ width: 85 }) } as unknown as Element;
    const { widthOf } = letterOf(sample);
    expect(widthOf("abc")).toBe(3 * 4.5);
    expect(widthOf("$11.1")).toBe(2 * 4.5 + 3 * 8.5);
  });
});

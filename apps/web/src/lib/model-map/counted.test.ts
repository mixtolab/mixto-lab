import { type DataModel, emptyDataModel } from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import type { JoinProposal, JoinProposals } from "@/lib/bring/api";
import { countedOffers, joinQuestions } from "./counted";

const id = (at: number) => `00000000-0000-4000-8000-00000000000${at}`;
const join = (from: string, to: string, column = "code") => ({
  from,
  to,
  on: [{ from: column, to: column }],
  cardinality: "many_to_one" as const,
  default: false,
});
const model = (
  tables: Readonly<Record<string, number>>,
  relations: DataModel["relations"] = {},
): DataModel => ({
  ...emptyDataModel(),
  tables: Object.fromEntries(
    Object.entries(tables).map(([name, at]) => [name, { datasetId: id(at), kind: "rows" }]),
  ),
  relations,
});
const proposal = (datasetId: number, more: Partial<JoinProposal> = {}): JoinProposal => ({
  datasetId: id(datasetId),
  name: "",
  own: { name: "code", label: null },
  other: { name: "id", label: null },
  one: "other",
  reviewed: 10,
  matched: 9,
  whole: true,
  fits: true,
  into: { kind: "new" },
  copies: [],
  ...more,
});
const answer = (proposals: JoinProposal[], best: number | null = 0): JoinProposals => ({
  proposals,
  best,
  costs: false,
  large: false,
  others: [],
  columns: [],
});
/** The same answer to everything that is asked. */
const offersOf = (one: DataModel, said: JoinProposals | null) => {
  const questions = joinQuestions(one);
  return countedOffers(one, questions, new Map(questions.map(({ key }) => [key, said])));
};

describe("what is counted", () => {
  it("is how each table nothing leads to would join the others", () => {
    const asked = joinQuestions(
      model({ visits: 1, rooms: 2, guides: 3 }, { room: join("visits", "rooms") }),
    );
    expect(asked).toMatchObject([{ table: "guides", among: [id(1), id(2)] }]);
  });

  it("is also what a table still does not look up, though another table leads there", () => {
    // Two tables of facts that share the brands: nothing takes the budget to the stores.
    const star = model(
      { sales: 1, budget: 2, stores: 3, brands: 4 },
      {
        store: join("sales", "stores"),
        brand: join("sales", "brands"),
        budgeted: join("budget", "brands"),
      },
    );
    expect(joinQuestions(star)).toMatchObject([{ table: "budget", among: [id(3)] }]);
    const whole = {
      ...star,
      relations: { ...star.relations, where: join("budget", "stores") },
    };
    expect(joinQuestions(whole)).toEqual([]);
  });

  it("is nothing with one table, with all of them joined, or with the same one twice", () => {
    expect(joinQuestions(model({}))).toEqual([]);
    expect(joinQuestions(model({ visits: 1 }))).toEqual([]);
    expect(
      joinQuestions(
        model(
          { visits: 1, rooms: 2, floors: 3 },
          { room: join("visits", "rooms"), floor: join("rooms", "floors") },
        ),
      ),
    ).toEqual([]);
    expect(joinQuestions(model({ visits: 1, again: 1 }))).toEqual([]);
  });

  it("leaves out the calendar, which the model joins on its own", () => {
    const own = model({ visits: 1, days: 2 });
    const time = { calendar: { table: "days" } } as unknown as NonNullable<DataModel["time"]>;
    expect(joinQuestions({ ...own, time })).toEqual([]);
  });
});

describe("the joins that are offered", () => {
  it("go from where a value repeats to where it is once, by columns called anything", () => {
    const two = model({ rooms: 2, visits: 1 });
    expect(offersOf(two, answer([proposal(2)]))).toMatchObject([
      { from: "visits", to: "rooms", on: [{ from: "code", to: "id" }] },
    ]);
    expect(offersOf(two, answer([proposal(2, { one: "own" })]))).toMatchObject([
      { from: "rooms", to: "visits", on: [{ from: "id", to: "code" }] },
    ]);
  });

  it("with a draw are both, and it is somebody who chooses", () => {
    const three = model({ a: 1, b: 2, c: 3 }, { ab: join("a", "b") });
    const both = answer([proposal(1), proposal(2)], null);
    expect(offersOf(three, both)?.map(({ to }) => to)).toEqual(["a", "b"]);
    expect(offersOf(three, answer([proposal(1), proposal(2)]))?.map(({ to }) => to)).toEqual(["a"]);
  });

  it("are none where the rows are not found, or would be counted more than once", () => {
    const two = model({ rooms: 2, visits: 1 });
    expect(offersOf(two, answer([], null))).toEqual([]);
    expect(offersOf(two, answer([proposal(2, { one: null })], null))).toEqual([]);
    expect(offersOf(two, answer([proposal(2, { fits: false })], null))).toEqual([]);
  });

  it("are left to the names while it is not known, or if counting costs", () => {
    const two = model({ rooms: 2, visits: 1 });
    expect(countedOffers(two, joinQuestions(two), new Map())).toBeNull();
    expect(offersOf(two, null)).toBeNull();
    expect(offersOf(two, { ...answer([], null), costs: true })).toBeNull();
  });

  it("are left to the names if nothing was found and one was too large to compare", () => {
    const two = model({ rooms: 2, visits: 1 });
    expect(offersOf(two, { ...answer([], null), large: true })).toBeNull();
    expect(offersOf(two, { ...answer([proposal(2)]), large: true })).toHaveLength(1);
  });
});

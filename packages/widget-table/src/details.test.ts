import { expect, it } from "vitest";
import { detailOf, isDetail, type Opens, withDetails } from "./details";

const opens = (given: Partial<Opens> = {}): Opens => ({
  nameLines: () => 0,
  under: ["before", "median", "rank"],
  listed: 0,
  ...given,
});
const read = (entries: ArrayLike<number>) =>
  Array.from(entries, (entry) => {
    if (!isDetail(entry)) return entry;
    const { row, kind, at } = detailOf(entry);
    return `${row}:${kind}:${at}`;
  });

it("opens under its row what it was, the one in the middle and its place", () => {
  const entries = Int32Array.from([-1, 2, 0]);
  expect(read(withDetails(entries, new Set([2]), opens()))).toEqual([
    -1,
    2,
    "2:before:0",
    "2:median:0",
    "2:rank:0",
    0,
  ]);
  // What goes, and in which order, is chosen; without figures there is only the name.
  expect(read(withDetails([2], new Set([2]), opens({ under: ["rank", "median"] })))).toEqual([
    2,
    "2:rank:0",
    "2:median:0",
  ]);
  const names = opens({ under: [], nameLines: () => 2 });
  expect(read(withDetails([2], new Set([2]), names))).toEqual([2, "2:name:0", "2:name:1"]);
});

it("lists the columns one under the other where they do not fit beside each other", () => {
  const list = opens({ listed: 2, nameLines: () => 9 });
  expect(read(withDetails([99_999], new Set([99_999]), list))).toEqual([
    99_999,
    "99999:name:0",
    "99999:name:1",
    "99999:name:2",
    "99999:name:3",
    "99999:column:0",
    "99999:column:1",
  ]);
});

it("leaves the rows as they are while none is open", () => {
  const entries = Int32Array.from([1, 0]);
  expect(withDetails(entries, new Set(), opens())).toBe(entries);
  expect(read(withDetails(entries, new Set([7]), opens()))).toEqual([1, 0]);
});

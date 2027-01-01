import { describe, expect, it } from "vitest";
import {
  answerableLimits,
  firstLimit,
  leftBehind,
  USAGE_GROUPS,
  USAGE_LIMITS,
  type UsedPage,
  usageGroup,
} from "./page-usage";

const page = (
  name: string,
  daysAgo: number | null,
  publishedAt: string | null = null,
): UsedPage => ({
  id: name,
  name,
  slug: name,
  folder: null,
  icon: null,
  maker: null,
  opens: 0,
  people: 0,
  readyMs: null,
  daysAgo,
  lastOpenedAt: null,
  publishedAt,
});

describe("the use of the pages", () => {
  it("puts each page in the group of its last opening", () => {
    const groups = [0, 1, 2, 7, 8, 30, 31, 90, 91, 180, 181, 4000, null].map(usageGroup);
    expect(groups).toEqual([
      "today",
      "yesterday",
      "week",
      "week",
      "month",
      "month",
      "quarter",
      "quarter",
      "half",
      "half",
      "older",
      "older",
      "never",
    ]);
  });

  it("each limit is the end of a group, so no group is cut in two", () => {
    const ends = USAGE_GROUPS.map(({ upTo }) => upTo);
    expect(USAGE_LIMITS.every((limit) => ends.includes(limit as never))).toBe(true);
  });

  it("offers only the limits it can answer", () => {
    expect(answerableLimits(0)).toEqual([]);
    expect(answerableLimits(6)).toEqual([]);
    expect(answerableLimits(7)).toEqual([7]);
    expect(answerableLimits(100)).toEqual([7, 30, 90]);
    expect([0, 12, 30, 500].map(firstLimit)).toEqual([null, 7, 30, 30]);
  });

  it("lists first what nobody has opened for the longest, and last what was just published", () => {
    const pages = [
      page("new", null, "2027-01-20T00:00:00.000Z"),
      page("month", 31),
      page("used", 30),
      page("never", null),
      page("half", 170),
      page("newer", null, "2027-01-25T00:00:00.000Z"),
    ];
    const names = (limit: Parameters<typeof leftBehind>[1]) =>
      leftBehind(pages, limit).map(({ name }) => name);
    expect(names(30)).toEqual(["never", "half", "month", "new", "newer"]);
    expect(names(90)).toEqual(["never", "half", "new", "newer"]);
    expect(names(null)).toEqual(["never", "new", "newer"]);
  });
});

/**
 * What is said of the use of the pages (ADR 0401): how long ago someone last opened each one, in
 * which group it goes and from how many days without openings it counts as left behind. Days are
 * those of the calendar of the workspace, so «today» starts at its midnight.
 */

import type { PageIcon } from "@mixto/core";

/** The groups, from the page opened today to the one nobody has opened. `upTo` is in days. */
export const USAGE_GROUPS = [
  { id: "today", upTo: 0 },
  { id: "yesterday", upTo: 1 },
  { id: "week", upTo: 7 },
  { id: "month", upTo: 30 },
  { id: "quarter", upTo: 90 },
  { id: "half", upTo: 180 },
  { id: "older", upTo: Number.POSITIVE_INFINITY },
  { id: "never", upTo: null },
] as const;
export type UsageGroup = (typeof USAGE_GROUPS)[number]["id"];

/** The days without openings that can be asked about: each one is the end of a group. */
export const USAGE_LIMITS = [7, 30, 90, 180] as const;
export type UsageLimit = (typeof USAGE_LIMITS)[number];

/** The days the openings are counted over. */
export const USAGE_DAYS = 30;

export interface UsedPage {
  id: string;
  name: string;
  slug: string;
  folder: string | null;
  icon: PageIcon | null;
  /** Who made it; null if they are no longer there. */
  maker: string | null;
  /** In the last `USAGE_DAYS`. */
  opens: number;
  people: number;
  /** The middle one of what its data took to arrive, in those same days. */
  readyMs: number | null;
  /** Days since someone last opened it; null if nobody has. */
  daysAgo: number | null;
  lastOpenedAt: string | null;
  /** Of a page nobody has opened: when it was first published, if that was after counting started. */
  publishedAt: string | null;
}

export interface PageUsage {
  /** Since when the workspace counts, and how many days ago that was. */
  since: string;
  sinceDays: number;
  pages: UsedPage[];
  /** The openings of the same stretch just before; null if it was not counted whole. */
  previousOpens: number | null;
}

const DAY_MS = 86_400_000;

/** The number of a calendar day (`YYYY-MM-DD`), to subtract one from another. */
export const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

export function usageGroup(daysAgo: number | null): UsageGroup {
  if (daysAgo === null) return "never";
  return USAGE_GROUPS.find(({ upTo }) => upTo !== null && daysAgo <= upTo)?.id ?? "older";
}

/** The limits that can be answered: nobody knows who opened a page before counting started. */
export const answerableLimits = (sinceDays: number): UsageLimit[] =>
  USAGE_LIMITS.filter((limit) => sinceDays >= limit);

/** The one it opens with: a month, or the longest there is while there is no month. */
export function firstLimit(sinceDays: number): UsageLimit | null {
  const limits = answerableLimits(sinceDays);
  return limits.includes(USAGE_DAYS) ? USAGE_DAYS : (limits.at(-1) ?? null);
}

/**
 * The pages nobody opened in those days, or never if there is no limit yet. First the ones that have
 * been so the longest; the ones published after counting started go last, the newest at the end.
 */
export function leftBehind(pages: readonly UsedPage[], limit: UsageLimit | null): UsedPage[] {
  const rank = (page: UsedPage) => (page.daysAgo !== null ? 1 : page.publishedAt === null ? 0 : 2);
  return pages
    .filter((page) => page.daysAgo === null || (limit !== null && page.daysAgo > limit))
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (b.daysAgo ?? 0) - (a.daysAgo ?? 0) ||
        (a.publishedAt ?? "").localeCompare(b.publishedAt ?? "") ||
        a.name.localeCompare(b.name),
    );
}

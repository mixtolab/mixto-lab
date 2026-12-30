/** Where a page stands: never published, published, or published with newer changes saved. */
export type PageStatus = "draft" | "published" | "changes";

export const PAGE_STATUS_TONES = {
  draft: "neutral",
  published: "success",
  changes: "warning",
} as const satisfies Readonly<Record<PageStatus, string>>;

export function pageStatus(page: {
  readonly published: { readonly number: number } | null;
  readonly latestNumber: number | null;
}): PageStatus {
  if (page.published === null) return "draft";
  // `latestNumber` only reaches whoever edits: for the others, a published one is published.
  return page.latestNumber !== null && page.latestNumber > page.published.number
    ? "changes"
    : "published";
}

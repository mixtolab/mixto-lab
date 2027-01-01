import { workspaceHref } from "@/lib/nav";

/** What the address of the data brings when it opens the requests. */
export const REQUESTS_ASKED = "requests";

export const requestsHref = (slug: string): string =>
  workspaceHref(slug, `/data?${REQUESTS_ASKED}=all`);

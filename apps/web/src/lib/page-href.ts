import { workspaceHref } from "./nav";

/** The address of a published page. It lives here because the server and the browser ask for it. */
export function pageHref(workspaceSlug: string, pageSlug: string): string {
  return workspaceHref(workspaceSlug, `/p/${encodeURIComponent(pageSlug)}`);
}

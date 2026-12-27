import { workspaceHref } from "./nav";

/** La dirección de una página publicada. Vive aquí porque la piden el servidor y el navegador. */
export function pageHref(workspaceSlug: string, pageSlug: string): string {
  return workspaceHref(workspaceSlug, `/p/${encodeURIComponent(pageSlug)}`);
}

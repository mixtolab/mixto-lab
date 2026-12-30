/**
 * Duplicating a page (ADR 0252) is creating another with the last saved of the first, through the
 * same routes there already are: that way the permissions and the check are those of creating.
 */
import type { PageIcon } from "@mixto/core";
import type { PageApiResult, PageClient } from "./client";
import { numberedSlug, slugFromName } from "./document";

/** How many addresses are tried before saying it could not be done. */
const ADDRESS_ATTEMPTS = 50;

export async function duplicatePage(
  client: Pick<PageClient, "versions" | "version" | "create">,
  source: { id: string; name: string },
  copy: { name: string; folder: string | null; icon?: PageIcon | null },
): Promise<PageApiResult<{ id: string }>> {
  const versions = await client.versions(source.id);
  if (!versions.ok) return versions;
  const latest = versions.value[0];
  if (latest === undefined) return missing();
  const version = await client.version(source.id, latest.id);
  if (!version.ok) return version;
  const original = version.value.document;
  // The title that followed the name follows the new one; one written apart is copied as is.
  const document =
    original.title === source.name ? { ...original, title: copy.name.trim() } : original;
  const base = slugFromName(copy.name) || "page";
  for (let attempt = 1; ; attempt += 1) {
    const created = await client.create({ ...copy, slug: numberedSlug(base, attempt), document });
    if (created.ok) return { ok: true, value: { id: created.value.page.id } };
    if (created.reason !== "slug_taken" || attempt === ADDRESS_ATTEMPTS) return created;
  }
}

const missing = () => ({
  ok: false as const,
  aborted: false,
  code: "not_found",
  reason: null,
  details: {},
});

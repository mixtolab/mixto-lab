/**
 * Duplicar una página (ADR 0252) es crear otra con lo último guardado de la primera, por las mismas
 * rutas que ya hay: así los permisos y la revisión son los de crear.
 */
import type { PageApiResult, PageClient } from "./client";
import { numberedSlug, slugFromName } from "./document";

/** Cuántas direcciones se prueban antes de decir que no se pudo. */
const ADDRESS_ATTEMPTS = 50;

export async function duplicatePage(
  client: Pick<PageClient, "versions" | "version" | "create">,
  source: { id: string; name: string },
  copy: { name: string; folder: string | null },
): Promise<PageApiResult<{ id: string }>> {
  const versions = await client.versions(source.id);
  if (!versions.ok) return versions;
  const latest = versions.value[0];
  if (latest === undefined) return missing();
  const version = await client.version(source.id, latest.id);
  if (!version.ok) return version;
  const original = version.value.document;
  // El título que seguía al nombre sigue al nuevo; uno escrito aparte se copia tal cual.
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

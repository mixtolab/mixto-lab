import { redirect } from "next/navigation";
import { Forbidden } from "@/components/forbidden";
import { settingsTabs } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";

/** Ajustes abre la primera sección que el rol permite. */
export default async function SettingsIndex({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getWorkspaceContext(slug);
  const [first] = settingsTabs(ctx.workspace.slug, ctx.allowed);
  if (first) redirect(first.href);
  return <Forbidden ctx={ctx} permission="settings.open" />;
}

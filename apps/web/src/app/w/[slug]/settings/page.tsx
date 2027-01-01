import { AccountSection } from "@/app/account/sections";
import { settingsHref } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";

/**
 * The list of sections, which the layout draws. Where there is room for both, beside it goes the
 * first one: the person's own account, which everybody has.
 */
export default async function SettingsIndex({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getWorkspaceContext(slug);
  return <AccountSection screen={settingsHref(ctx.workspace.slug)} />;
}

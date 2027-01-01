import { AccountSection } from "@/app/account/sections";
import { settingsHref } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";

export default async function AccountSettings({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getWorkspaceContext(slug);
  return <AccountSection screen={settingsHref(ctx.workspace.slug, "account")} />;
}

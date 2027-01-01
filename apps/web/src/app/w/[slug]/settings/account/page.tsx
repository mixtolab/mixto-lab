import { AccountSection } from "@/app/account/sections";
import { settingsHref } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";

export default async function AccountSettings({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ reauth?: string | string[]; connect?: string | string[] }>;
}) {
  const [{ slug }, { reauth, connect }] = await Promise.all([params, searchParams]);
  const ctx = await getWorkspaceContext(slug);
  return (
    <AccountSection
      screen={settingsHref(ctx.workspace.slug, "account")}
      reauth={reauth}
      connect={connect}
    />
  );
}

import { SessionsSection } from "@/app/account/sections";
import { settingsHref } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";

export default async function SessionsSettings({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ reauth?: string | string[] }>;
}) {
  const [{ slug }, { reauth }] = await Promise.all([params, searchParams]);
  const ctx = await getWorkspaceContext(slug);
  return (
    <SessionsSection
      screen={settingsHref(ctx.workspace.slug, "sessions")}
      failed={reauth === "failed"}
    />
  );
}

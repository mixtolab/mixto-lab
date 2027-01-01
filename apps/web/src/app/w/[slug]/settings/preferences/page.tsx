import { PreferencesSection } from "@/app/account/sections";
import { getWorkspaceContext } from "@/server/access";

export default async function PreferencesSettings({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  await getWorkspaceContext(slug);
  return <PreferencesSection />;
}

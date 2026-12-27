import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { settingsTabs } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";
import { SettingsTabs } from "./settings-tabs";

export default async function SettingsLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("settings")]);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("title")} />
      <SettingsTabs tabs={settingsTabs(ctx.workspace.slug, ctx.allowed)} />
      <div>{children}</div>
    </div>
  );
}

import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { buttonPrimary, StatePanel } from "@/components/state-panel";
import { UsageScreen } from "@/components/usage/usage-screen";
import { workspaceHref } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";
import { getDb } from "@/server/db";
import { pageUsage } from "@/server/page-usage";

/** How much the pages of the workspace are used (ADR 0401). For whoever builds them. */
export default async function UsagePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("usage")]);
  if (!ctx.allowed("page.edit")) return <Forbidden ctx={ctx} permission="page.edit" />;
  const usage = await pageUsage(getDb(), ctx.actor, ctx.workspace, new Date());
  if (usage.pages.length === 0) {
    return (
      <StatePanel
        title={t("emptyTitle")}
        body={t("emptyBody")}
        action={
          <Link className={buttonPrimary} href={workspaceHref(slug, "/pages")}>
            {t("emptyAction")}
          </Link>
        }
      />
    );
  }
  return <UsageScreen slug={slug} usage={usage} />;
}

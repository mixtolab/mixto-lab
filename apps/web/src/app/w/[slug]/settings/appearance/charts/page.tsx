import { getTranslations } from "next-intl/server";
import { ChartSample } from "@/components/charts/chart-sample";
import { Forbidden } from "@/components/forbidden";
import { PageHeader } from "@/components/page-header";
import { settingsHref } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";

/** Sample charts with the workspace theme and the person's mode. */
export default async function ChartSamplePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([
    getWorkspaceContext(slug),
    getTranslations("settings.appearance"),
  ]);
  if (!ctx.allowed("appearance.edit")) return <Forbidden ctx={ctx} permission="appearance.edit" />;
  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        back={{ href: settingsHref(ctx.workspace.slug, "appearance"), label: t("charts.back") }}
        title={t("charts.title")}
        subtitle={t("charts.intro")}
      />
      <ChartSample />
    </section>
  );
}

import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChartSample } from "@/components/charts/chart-sample";
import { Forbidden } from "@/components/forbidden";
import { workspaceHref } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";

/** Gráficos de muestra con el tema del espacio y el modo de la persona. */
export default async function ChartSamplePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([
    getWorkspaceContext(slug),
    getTranslations("settings.appearance"),
  ]);
  if (!ctx.allowed("appearance.edit")) return <Forbidden ctx={ctx} permission="appearance.edit" />;
  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-subtitle font-strong">{t("charts.title")}</h2>
        <p className="text-body text-muted-foreground">{t("charts.intro")}</p>
        <Link
          href={workspaceHref(ctx.workspace.slug, "/settings/appearance")}
          className="self-start text-body text-primary underline"
        >
          {t("charts.back")}
        </Link>
      </div>
      <ChartSample />
    </section>
  );
}

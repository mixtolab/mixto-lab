import { getTranslations } from "next-intl/server";
import { UiCatalog } from "@/components/catalog/ui-catalog";
import { Forbidden } from "@/components/forbidden";
import { PageHeader } from "@/components/page-header";
import { settingsHref } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";

/** The live catalog of the base components, with the workspace theme (ADR 0161). */
export default async function UiCatalogPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("uiCatalog")]);
  if (!ctx.allowed("appearance.edit")) return <Forbidden ctx={ctx} permission="appearance.edit" />;
  return (
    <section className="flex min-w-0 flex-col gap-6">
      <PageHeader
        back={{ href: settingsHref(ctx.workspace.slug, "appearance"), label: t("back") }}
        title={t("title")}
        subtitle={t("intro")}
      />
      <UiCatalog />
    </section>
  );
}

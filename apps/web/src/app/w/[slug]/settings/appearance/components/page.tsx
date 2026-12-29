import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { UiCatalog } from "@/components/catalog/ui-catalog";
import { Forbidden } from "@/components/forbidden";
import { workspaceHref } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";

/** The live catalog of the base components, with the workspace theme (ADR 0161). */
export default async function UiCatalogPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("uiCatalog")]);
  if (!ctx.allowed("appearance.edit")) return <Forbidden ctx={ctx} permission="appearance.edit" />;
  return (
    <section className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-subtitle font-strong">{t("title")}</h2>
        <p className="text-body text-muted-foreground">{t("intro")}</p>
        <Link
          href={workspaceHref(ctx.workspace.slug, "/settings/appearance")}
          className="self-start text-body text-primary underline"
        >
          {t("back")}
        </Link>
      </div>
      <UiCatalog />
    </section>
  );
}

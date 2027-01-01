import { getTranslations } from "next-intl/server";
import { TokenCatalog } from "@/components/catalog/token-catalog";
import { Forbidden } from "@/components/forbidden";
import { PageHeader } from "@/components/page-header";
import { settingsHref } from "@/lib/nav";
import { getAppFormat } from "@/lib/server-format";
import { CATALOG_GROUPS, type CatalogGroupId } from "@/lib/token-catalog";
import { getWorkspaceContext } from "@/server/access";
import { getDb } from "@/server/db";
import { workspaceTheme } from "@/server/theme";

/** The token catalog of the workspace theme, in light and in dark. */
export default async function TokenCatalogPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([
    getWorkspaceContext(slug),
    getTranslations("settings.appearance"),
  ]);
  if (!ctx.allowed("appearance.edit")) return <Forbidden ctx={ctx} permission="appearance.edit" />;
  const format = await getAppFormat(ctx.workspace);
  const tokens = await workspaceTheme(getDb(), ctx.workspace.id);
  const groups = Object.fromEntries(
    CATALOG_GROUPS.map((id) => [id, t(`catalog.groups.${id}`)]),
  ) as Record<CatalogGroupId, string>;
  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        back={{ href: settingsHref(ctx.workspace.slug, "appearance"), label: t("catalog.back") }}
        title={t("catalog.title")}
        subtitle={t("catalog.intro")}
      />
      <TokenCatalog
        tokens={tokens}
        labels={{
          modes: { light: t("light"), dark: t("dark") },
          groups,
          follows: t("catalog.follows"),
          sample: {
            title: t("catalog.sample.title"),
            heading: t("catalog.sample.heading"),
            body: t("catalog.sample.body"),
            caption: t("catalog.sample.caption"),
            card: t("catalog.sample.card"),
            menu: t("catalog.sample.menu"),
            tableHeader: t("catalog.sample.tableHeader"),
            raised: t("catalog.sample.raised"),
            floating: t("catalog.sample.floating"),
            radiusSmall: t("catalog.sample.radiusSmall"),
            radiusBase: t("catalog.sample.radiusBase"),
            radiusLarge: t("catalog.sample.radiusLarge"),
            radiusPill: t("catalog.sample.radiusPill"),
            // Made-up numbers.
            figures: [1111, 8888.88].map((n) => format.number(n, 2)).join(" · "),
          },
        }}
      />
    </section>
  );
}

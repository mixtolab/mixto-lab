import { THEME_COLOR_TOKENS, type ThemeTokens } from "@mixto/core";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { FactoryThemeOffer } from "@/components/appearance/factory-theme-offer";
import { ColorSwatch } from "@/components/color-swatch";
import { Forbidden } from "@/components/forbidden";
import { workspaceHref } from "@/lib/nav";
import { compareThemes } from "@/lib/theme-comparison";
import { getWorkspaceContext } from "@/server/access";
import { getDb } from "@/server/db";
import { factoryThemeOffer, workspaceTheme } from "@/server/theme";
import { acceptFactoryThemeAction } from "../actions";

type Variant = "light" | "dark";

/**
 * View of the workspace theme, light and dark. The only thing changed here is accepting a new
 * factory theme; editing arrives with the theme editor (F3).
 */
export default async function AppearanceSettings({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([
    getWorkspaceContext(slug),
    getTranslations("settings.appearance"),
  ]);
  if (!ctx.allowed("appearance.edit")) return <Forbidden ctx={ctx} permission="appearance.edit" />;
  const [tokens, offer] = await Promise.all([
    workspaceTheme(getDb(), ctx.workspace.id),
    factoryThemeOffer(getDb(), ctx.workspace.id),
  ]);
  return (
    <section className="flex flex-col gap-6">
      <p className="text-body text-muted-foreground">{t("intro")}</p>
      <FactoryThemeOffer
        action={acceptFactoryThemeAction.bind(null, ctx.workspace.slug)}
        offer={
          offer && {
            version: offer.version,
            target: offer.target,
            comparison: compareThemes(offer.now, offer.next),
          }
        }
      />
      <Link
        href={workspaceHref(ctx.workspace.slug, "/settings/appearance/catalog")}
        className="self-start text-body text-primary underline"
      >
        {t("catalog.open")}
      </Link>
      <Link
        href={workspaceHref(ctx.workspace.slug, "/settings/appearance/charts")}
        className="self-start text-body text-primary underline"
      >
        {t("charts.open")}
      </Link>
      <Link
        href={workspaceHref(ctx.workspace.slug, "/settings/appearance/components")}
        className="self-start text-body text-primary underline"
      >
        {t("components.open")}
      </Link>
      <dl className="grid max-w-2xl gap-x-6 gap-y-2 text-body sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">{t("radius")}</dt>
        <dd>{tokens.radius}</dd>
        <dt className="text-muted-foreground">{t("fontSans")}</dt>
        <dd className="break-words">{tokens.fontSans}</dd>
        <dt className="text-muted-foreground">{t("fontMono")}</dt>
        <dd className="break-words font-mono">{tokens.fontMono}</dd>
      </dl>
      <div className="grid gap-6 lg:grid-cols-2">
        {(["light", "dark"] as const).map((variant) => (
          <Palette key={variant} variant={variant} tokens={tokens} title={t(variant)} t={t} />
        ))}
      </div>
    </section>
  );
}

function Palette({
  variant,
  tokens,
  title,
  t,
}: {
  variant: Variant;
  tokens: ThemeTokens;
  title: string;
  t: Awaited<ReturnType<typeof getTranslations<"settings.appearance">>>;
}) {
  const colors = tokens[variant];
  return (
    <section className="flex flex-col gap-3 rounded-theme border bg-surface p-4 text-surface-foreground">
      <h2 className="font-emphasis">{title}</h2>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {THEME_COLOR_TOKENS.map((token) => (
          <li key={token} className="flex items-center gap-3 text-body">
            <ColorSwatch color={colors[token]} className="rounded-theme" />
            <span className="min-w-0 flex-1 truncate">{t(`tokens.${token}`)}</span>
            <code className="text-caption text-muted-foreground">{colors[token]}</code>
          </li>
        ))}
      </ul>
    </section>
  );
}

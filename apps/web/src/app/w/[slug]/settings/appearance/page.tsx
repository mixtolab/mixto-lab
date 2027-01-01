import { THEME_COLOR_TOKENS, THEME_MODES, type ThemeMode, type ThemeTokens } from "@mixto/core";
import { buttonClass } from "@mixto/ui";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { FactoryThemeOffer } from "@/components/appearance/factory-theme-offer";
import { ColorSwatch } from "@/components/color-swatch";
import { Forbidden } from "@/components/forbidden";
import { SettingsList, SettingsRow, SettingsSection } from "@/components/settings/section";
import { workspaceHref } from "@/lib/nav";
import { getAppFormat } from "@/lib/server-format";
import { compareThemes } from "@/lib/theme-comparison";
import { getWorkspaceContext } from "@/server/access";
import { getDb } from "@/server/db";
import { factoryThemeOffer, workspaceTheme } from "@/server/theme";
import { acceptFactoryThemeAction } from "../actions";

/** The colors that are told apart in a chart, in the order they are given to the series. */
const SERIES = ["chart1", "chart2", "chart3", "chart4", "chart5", "chart6"] as const;

/** A figure that is not of any workspace: it is only to see the letter and the numbers. */
const SAMPLE_FIGURE = 1284;

/** The first font of the list, which is the one that is seen; the rest are in case it is missing. */
const fontName = (stack: string) =>
  (stack.split(",")[0] ?? stack).trim().replace(/^["']|["']$/g, "");

/**
 * The workspace theme, in light and in dark at once. The only thing changed here is accepting a new
 * factory theme; editing arrives with the theme editor (F3). What only serves whoever develops with
 * Mixto Lab is folded at the end.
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
  const [tokens, offer, format] = await Promise.all([
    workspaceTheme(getDb(), ctx.workspace.id),
    factoryThemeOffer(getDb(), ctx.workspace.id),
    getAppFormat(ctx.workspace),
  ]);
  const sample = {
    figure: format.number(SAMPLE_FIGURE),
    button: t("sampleButton"),
  };
  return (
    <SettingsSection title={t("title")} intro={t("intro")}>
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
      <div className="grid gap-3 sm:grid-cols-2">
        {THEME_MODES.map((mode) => (
          <Sample key={mode} mode={mode} tokens={tokens} title={t(mode)} {...sample} />
        ))}
      </div>
      <SettingsList>
        <SettingsRow name={t("fontSans")}>{fontName(tokens.fontSans)}</SettingsRow>
        <SettingsRow name={t("radius")}>{t("pixels", { value: tokens.radius })}</SettingsRow>
      </SettingsList>
      <div className="flex flex-col gap-4">
        <Fold title={t("colors", { count: THEME_COLOR_TOKENS.length })}>
          <div className="grid gap-4 @lg:grid-cols-2">
            {THEME_MODES.map((mode) => (
              <Palette key={mode} mode={mode} tokens={tokens} title={t(mode)} t={t} />
            ))}
          </div>
        </Fold>
        <Fold title={t("developers")}>
          <ul className="flex flex-wrap gap-x-5 gap-y-2">
            {(["components", "charts", "catalog"] as const).map((page) => (
              <li key={page}>
                <Link
                  href={workspaceHref(ctx.workspace.slug, `/settings/appearance/${page}`)}
                  className="text-primary underline underline-offset-4"
                >
                  {t(`${page}.open`)}
                </Link>
              </li>
            ))}
          </ul>
        </Fold>
      </div>
    </SettingsSection>
  );
}

function Fold({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="@container text-body">
      <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">
        {title}
      </summary>
      <div className="pt-3">{children}</div>
    </details>
  );
}

/** The theme as it is seen: each sample fixes its mode, whatever that of whoever looks. */
function Sample({
  mode,
  tokens,
  title,
  figure,
  button,
}: {
  mode: ThemeMode;
  tokens: ThemeTokens;
  title: string;
  figure: string;
  button: string;
}) {
  return (
    <div
      data-mx-scope={mode}
      className="flex flex-col items-start gap-2.5 rounded-theme-large border bg-card p-3.5 text-card-foreground"
    >
      <p className="text-caption text-muted-foreground">{title}</p>
      <p className="numeric text-title font-strong">{figure}</p>
      <div className="flex gap-1.5">
        {SERIES.map((token) => (
          <ColorSwatch
            key={token}
            color={tokens[mode][token]}
            className="size-4.5 rounded-theme-small"
          />
        ))}
      </div>
      <span aria-hidden className={`${buttonClass("primary", "small")} pointer-events-none`}>
        {button}
      </span>
    </div>
  );
}

function Palette({
  mode,
  tokens,
  title,
  t,
}: {
  mode: ThemeMode;
  tokens: ThemeTokens;
  title: string;
  t: Awaited<ReturnType<typeof getTranslations<"settings.appearance">>>;
}) {
  const colors = tokens[mode];
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-theme-large border bg-card p-4 text-card-foreground">
      <h3 className="font-emphasis">{title}</h3>
      <ul className="flex flex-col gap-2">
        {THEME_COLOR_TOKENS.map((token) => (
          <li key={token} className="flex items-center gap-3 text-body">
            <ColorSwatch color={colors[token]} className="rounded-theme" />
            <span className="min-w-0 flex-1 wrap-anywhere">{t(`tokens.${token}`)}</span>
            <code className="text-caption text-muted-foreground">{colors[token]}</code>
          </li>
        ))}
      </ul>
    </section>
  );
}

import { componentSizes } from "@mixto/core";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { ChartFormatProvider } from "@/components/charts/chart-format-provider";
import { TableRowHeightProvider } from "@/components/datasets/table-row-height-provider";
import { AppShell } from "@/components/shell/app-shell";
import { SIGN_OUT_FORM_ID } from "@/components/shell/constants";
import { ThemeStyle } from "@/components/theme-style";
import { dataLocale } from "@/lib/format";
import { buildNav, workspaceHref } from "@/lib/nav";
import { pageStatus } from "@/lib/page-status";
import { FormatRegionProvider } from "@/lib/use-format";
import { getWorkspaceContext } from "@/server/access";
import { ACCOUNT_PATH, SIGN_OUT_PATH } from "@/server/auth/paths";
import { servedOverHttps } from "@/server/config";
import { getDb } from "@/server/db";
import { favoritePageIds } from "@/server/page-favorites";
import { listPages } from "@/server/pages";
import { currentMode, sidebarCollapsed } from "@/server/preferences";
import { workspaceCompiledTheme } from "@/server/theme";
import { workspacesOfUser } from "@/server/workspaces";

/**
 * Everything inside a workspace: its theme, its time zone, the format of its data and the shell
 * with the sections the person's role allows.
 */
export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const ctx = await getWorkspaceContext(slug);
  const db = getDb();
  const [theme, workspaces, mode, collapsed, pages, favorites] = await Promise.all([
    workspaceCompiledTheme(db, ctx.workspace.id),
    workspacesOfUser(db, ctx.viewer.id),
    currentMode(),
    sidebarCollapsed(),
    ctx.allowed("page.view") ? listPages({ db }, ctx.actor, ctx.workspace.id) : [],
    favoritePageIds(db, ctx.actor, ctx.workspace.id),
  ]);
  const createActions = [
    ...(ctx.allowed("page.edit")
      ? [{ id: "page" as const, href: workspaceHref(slug, "/pages/new") }]
      : []),
    ...(ctx.allowed("connection.manage")
      ? [{ id: "connection" as const, href: workspaceHref(slug, "/connections/new") }]
      : []),
    ...(ctx.allowed("query.edit")
      ? [{ id: "dataset" as const, href: workspaceHref(slug, "/datasets/new") }]
      : []),
  ];
  const current = { slug: ctx.workspace.slug, name: ctx.workspace.name };
  return (
    <NextIntlClientProvider timeZone={ctx.workspace.timezone}>
      <FormatRegionProvider region={ctx.workspace.formatLocale}>
        <ThemeStyle theme={theme} />
        {/* Signing out is a normal submission to a route (ADR 0058); the account menu triggers it. */}
        <form id={SIGN_OUT_FORM_ID} method="post" action={SIGN_OUT_PATH} hidden />
        <AppShell
          workspace={current}
          workspaces={workspaces.length > 0 ? workspaces : [current]}
          viewer={{ name: ctx.viewer.name, email: ctx.viewer.email }}
          nav={buildNav(ctx.workspace.slug, ctx.allowed)}
          pages={pages
            .filter((p) => p.published !== null)
            .map((p) => ({
              slug: p.slug,
              name: p.name,
              icon: p.icon,
              favorite: favorites.has(p.id),
              changed: pageStatus(p) === "changes",
            }))}
          createActions={createActions}
          mode={mode}
          initiallyCollapsed={collapsed}
          secureCookies={servedOverHttps()}
          accountHref={`${ACCOUNT_PATH}?from=${encodeURIComponent(workspaceHref(ctx.workspace.slug))}`}
        >
          <ChartThemeProvider tokens={theme.tokens}>
            <ChartFormatProvider
              locale={dataLocale(ctx.workspace)}
              fallbackLocale={ctx.workspace.locale}
              timeZone={ctx.workspace.timezone}
              currency={ctx.workspace.currency}
              weekStart={ctx.workspace.weekStart}
            >
              <TableRowHeightProvider height={componentSizes.tableRowHeight[theme.tokens.density]}>
                {children}
              </TableRowHeightProvider>
            </ChartFormatProvider>
          </ChartThemeProvider>
        </AppShell>
      </FormatRegionProvider>
    </NextIntlClientProvider>
  );
}

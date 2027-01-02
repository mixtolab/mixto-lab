"use client";

import { ScreenEntrance } from "@mixto/widgets-kit/entrance-stage";
import { PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useState } from "react";
import { Logo } from "@/components/logo";
import { sidebarCookie } from "@/lib/cookie-names";
import { isWorkbench, type NavItem, workspaceHref } from "@/lib/nav";
import { BottomNavLinks, type ShellPage, SideNav } from "./nav-links";
import type { CreateAction } from "./shell-menus";
import { ShellOfferProvider } from "./shell-tools";
import { Topbar } from "./topbar";
import { useCommandPalette } from "./use-command-palette";
import { UserMenu, type Viewer } from "./user-menu";
import { type WorkspaceSummary, WorkspaceSwitcher } from "./workspace-switcher";

export interface AppShellProps {
  workspace: WorkspaceSummary;
  workspaces: WorkspaceSummary[];
  viewer: Viewer;
  nav: NavItem[];
  /** The published pages the person can open. */
  pages?: readonly ShellPage[];
  /** What the person can create from «Nuevo». */
  createActions?: readonly CreateAction[];
  /** Sidebar collapsed, as the person left it in this browser. */
  initiallyCollapsed: boolean;
  /** The app goes over https: the bar cookie carries `Secure` and `__Host-` (ADR 0058). */
  secureCookies: boolean;
  /** Where «Tu cuenta» leads in the account menu. */
  accountHref: string;
  children: ReactNode;
}

/**
 * App shell inside a workspace.
 *
 * - Desktop (1024 px or more): sidebar with text, which can be collapsed to icons, and a header
 *   with the path, the search box and «Nuevo».
 * - Tablet (768 to 1023 px): the same with the icon sidebar.
 * - Phone (less than 768 px): top bar with the workspace, the search box and the account, and
 *   bottom bar with the sections within thumb reach.
 *
 * Sections arrive already filtered by permission from the server.
 */
export function AppShell({
  workspace,
  workspaces,
  viewer,
  nav,
  pages = [],
  createActions = [],
  initiallyCollapsed,
  secureCookies,
  accountHref,
  children,
}: AppShellProps) {
  const t = useTranslations("shell");
  const pathname = usePathname();
  const [chosen, setChosen] = useState(initiallyCollapsed);
  /** Where one builds, the room is for that: the sidebar starts as icons, and it can be opened. */
  const [openedIn, setOpenedIn] = useState<string | null>(null);
  const builds = isWorkbench(pathname);
  const collapsed = builds ? openedIn !== pathname : chosen;
  const labels = collapsed ? "never" : "wide";
  const search = useCommandPalette({
    workspaceSlug: workspace.slug,
    items: nav,
    pages,
    actions: createActions,
  });

  const { show } = search;
  const offer = useMemo(
    () => ({ home: workspaceHref(workspace.slug), actions: createActions, onSearch: show }),
    [workspace.slug, createActions, show],
  );

  function toggle() {
    const next = !collapsed;
    if (builds) {
      setOpenedIn(next ? null : pathname);
      return;
    }
    setChosen(next);
    // biome-ignore lint/suspicious/noDocumentCookie: interface preference, without sensitive data
    document.cookie = sidebarCookie(next ? "collapsed" : "expanded", secureCookies);
  }

  return (
    // A screen where one builds takes the whole room (`data-workbench`): without the header of the
    // app nor, on a phone, the bar at the bottom. It brings its own way back. One that is a place of
    // the menu (`data-full`) takes the whole width, with its own bar instead of the header. On a
    // phone, one that also brings the logo and the search box (`data-own-bar`) is the only bar.
    <div className="group/app min-h-dvh">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:layer-popover focus:rounded-theme focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground"
      >
        {t("skipToContent")}
      </a>

      <aside
        data-collapsed={collapsed ? "" : undefined}
        className={`fixed inset-y-0 left-0 layer-overlay hidden w-13 flex-col border-r bg-sidebar text-foreground md:flex ${
          collapsed ? "" : "lg:w-54"
        }`}
      >
        <div
          className={`flex shrink-0 items-center gap-1 px-2 pt-3 pb-1 ${collapsed ? "flex-col" : "flex-col lg:flex-row lg:justify-between lg:px-4"}`}
        >
          {collapsed ? (
            <Logo variant="symbol" className="h-7" />
          ) : (
            <>
              <Logo variant="symbol" className="h-7 lg:hidden" />
              <Logo className="hidden h-6 lg:block" />
            </>
          )}
          <button
            type="button"
            onClick={toggle}
            aria-expanded={!collapsed}
            aria-label={collapsed ? t("expand") : t("collapse")}
            title={collapsed ? t("expand") : t("collapse")}
            className="hidden size-7.5 shrink-0 items-center justify-center rounded-theme text-muted-foreground hover:bg-accent hover:text-accent-foreground lg:flex"
          >
            {collapsed ? (
              <PanelLeftOpen aria-hidden className="size-4" />
            ) : (
              <PanelLeftClose aria-hidden className="size-4" />
            )}
          </button>
        </div>
        <div className="shrink-0 p-2">
          <WorkspaceSwitcher current={workspace} workspaces={workspaces} labels={labels} compact />
        </div>
        <SideNav workspaceSlug={workspace.slug} items={nav} pages={pages} labels={labels} />
        <div className="shrink-0 px-2 pb-2">
          <UserMenu viewer={viewer} labels={labels} side="top" accountHref={accountHref} />
        </div>
      </aside>

      <header className="sticky top-0 layer-nav flex h-12 items-center gap-2 border-b bg-surface px-2 text-surface-foreground group-has-[[data-own-bar]]/app:hidden md:hidden">
        <Logo variant="symbol" className="ml-2 h-6" />
        <div className="min-w-0 flex-1">
          <WorkspaceSwitcher current={workspace} workspaces={workspaces} labels="always" />
        </div>
        <button
          type="button"
          onClick={search.show}
          aria-haspopup="dialog"
          aria-label={t("search.open")}
          className="flex size-touch shrink-0 items-center justify-center rounded-theme hover:bg-accent hover:text-accent-foreground"
        >
          <Search aria-hidden className="size-5" />
        </button>
        <div className="shrink-0">
          <UserMenu viewer={viewer} labels="never" side="bottom" accountHref={accountHref} />
        </div>
      </header>

      <ShellOfferProvider offer={offer}>
        {/* The header goes outside <main>: «Saltar al contenido» skips it. */}
        <div className={`md:pl-13 ${collapsed ? "" : "lg:pl-54"}`}>
          <Topbar workspaceSlug={workspace.slug} items={nav} pages={pages} />
          {/* `--mx-sticky-top`: how much the fixed header covers of what also stays at the top, and
              `--mx-sticky-bottom`, how much the bar of a phone covers of what stays at the bottom. */}
          <main
            id="content"
            tabIndex={-1}
            className="scroll-mt-12 group-has-[[data-workbench]]/app:pb-0 pb-[calc(var(--mx-nav-bar-height)+env(safe-area-inset-bottom))] [--mx-sticky-bottom:calc(var(--mx-nav-bar-height)+env(safe-area-inset-bottom))] [--mx-sticky-top:calc(var(--spacing)*12)] md:scroll-mt-11 md:pb-0 md:[--mx-sticky-bottom:0px] md:[--mx-sticky-top:calc(var(--spacing)*11)] md:group-has-[[data-full]]/app:[--mx-sticky-top:0px]"
          >
            <ScreenEntrance
              screen={pathname}
              className="mx-auto w-full max-w-290 px-4 py-4 has-[>[data-full]]:max-w-none has-[>[data-full]]:p-0 has-[>[data-workbench]]:max-w-none has-[>[data-workbench]]:p-0 md:px-5 md:py-5"
            >
              {children}
            </ScreenEntrance>
          </main>
        </div>
      </ShellOfferProvider>

      {search.palette}

      <nav
        aria-label={t("mainNav")}
        className="group-has-[[data-workbench]]/app:hidden fixed inset-x-0 bottom-0 layer-nav h-[calc(var(--mx-nav-bar-height)+env(safe-area-inset-bottom))] border-t bg-surface pb-[env(safe-area-inset-bottom)] text-surface-foreground md:hidden"
      >
        <BottomNavLinks items={nav} />
      </nav>
    </div>
  );
}

"use client";

import { durationScale, easingScale } from "@mixto/core/motion";
import { ScreenEntrance } from "@mixto/widgets-kit/entrance-stage";
import { PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Logo } from "@/components/logo";
import { sidebarCookie } from "@/lib/cookie-names";
import type { Mode } from "@/lib/mode";
import type { NavItem } from "@/lib/nav";
import { BottomNavLinks, type ShellPage, SideNav } from "./nav-links";
import type { CreateAction } from "./shell-menus";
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
  mode: Mode;
  /** Sidebar collapsed, as the person left it in this browser. */
  initiallyCollapsed: boolean;
  /** The app goes over https: the bar cookie carries `Secure` and `__Host-` (ADR 0058). */
  secureCookies: boolean;
  /** Where «Cuenta» leads in the account menu, with where one comes from. */
  accountHref: string;
  children: ReactNode;
}

/**
 * The sidebar and what is beside it glide to their new width instead of jumping (ADR 0305). The
 * page is laid out only once, at its final size, and what is seen moving is where it was: charts
 * and tables are not measured again on every frame.
 */
function useSidebarGlide(collapsed: boolean) {
  const sidebar = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const width = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is measured each time it changes
  useLayoutEffect(() => {
    if (!sidebar.current || !content.current) return;
    const now = sidebar.current.getBoundingClientRect().width;
    const before = width.current;
    width.current = now;
    if (before === null || before === now) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const pace = {
      duration: durationScale.panel,
      easing: `cubic-bezier(${easingScale.panel.join(",")})`,
    };
    // What is inside is already laid out at its final width: to get narrower, the rest is padding;
    // to get wider, it is uncovered.
    const rest = Math.abs(before - now);
    const frames =
      now < before
        ? [{ width: `${before}px`, paddingRight: `${rest}px`, offset: 0 }]
        : [{ clipPath: `inset(0 ${rest}px 0 0)` }, { clipPath: "inset(0)" }];
    sidebar.current.animate(frames, pace);
    content.current.animate([{ transform: `translateX(${before - now}px)`, offset: 0 }], pace);
  }, [collapsed]);
  return { sidebar, content };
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
  mode,
  initiallyCollapsed,
  secureCookies,
  accountHref,
  children,
}: AppShellProps) {
  const t = useTranslations("shell");
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  const labels = collapsed ? "never" : "wide";
  const { sidebar, content } = useSidebarGlide(collapsed);
  const pathname = usePathname();
  const search = useCommandPalette({
    workspaceSlug: workspace.slug,
    items: nav,
    pages,
    actions: createActions,
  });

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    // biome-ignore lint/suspicious/noDocumentCookie: interface preference, without sensitive data
    document.cookie = sidebarCookie(next ? "collapsed" : "expanded", secureCookies);
  }

  return (
    // What glides to its place does not make the page scroll sideways.
    <div className="min-h-dvh overflow-x-clip">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:layer-popover focus:rounded-theme focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground"
      >
        {t("skipToContent")}
      </a>

      <aside
        ref={sidebar}
        data-collapsed={collapsed ? "" : undefined}
        className={`fixed inset-y-0 left-0 layer-overlay hidden w-16 flex-col border-r bg-sidebar text-foreground md:flex ${
          collapsed ? "" : "lg:w-63"
        }`}
      >
        <div
          className={`flex shrink-0 items-center gap-1 px-4 pt-4 pb-1 ${collapsed ? "flex-col" : "flex-col lg:flex-row lg:justify-between"}`}
        >
          {collapsed ? (
            <Logo variant="symbol" className="h-8" />
          ) : (
            <>
              <Logo variant="symbol" className="h-8 lg:hidden" />
              <Logo className="hidden h-7 lg:block" />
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
          <UserMenu
            viewer={viewer}
            mode={mode}
            labels={labels}
            side="top"
            accountHref={accountHref}
          />
        </div>
      </aside>

      <header className="sticky top-0 layer-nav flex h-14 items-center gap-2 border-b bg-surface px-2 text-surface-foreground md:hidden">
        <Logo variant="symbol" className="ml-2 h-8" />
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
          <UserMenu
            viewer={viewer}
            mode={mode}
            labels="never"
            side="bottom"
            accountHref={accountHref}
          />
        </div>
      </header>

      {/* The header goes outside <main>: «Saltar al contenido» skips it. */}
      <div ref={content} className={`md:pl-16 ${collapsed ? "" : "lg:pl-63"}`}>
        <Topbar
          workspaceSlug={workspace.slug}
          items={nav}
          pages={pages}
          actions={createActions}
          onSearch={search.show}
          mac={search.mac}
        />
        {/* `--mx-sticky-top`: how much the fixed header covers of what also stays at the top. */}
        <main
          id="content"
          tabIndex={-1}
          className="scroll-mt-14 pb-[calc(var(--mx-nav-bar-height)+env(safe-area-inset-bottom))] [--mx-sticky-top:calc(var(--spacing)*14)] md:scroll-mt-11.5 md:pb-0 md:[--mx-sticky-top:calc(var(--spacing)*11.5)]"
        >
          <ScreenEntrance
            screen={pathname}
            className="mx-auto w-full max-w-290 px-4 py-6 md:px-7 md:py-7"
          >
            {children}
          </ScreenEntrance>
        </main>
      </div>

      {search.palette}

      <nav
        aria-label={t("mainNav")}
        className="fixed inset-x-0 bottom-0 layer-nav h-[calc(var(--mx-nav-bar-height)+env(safe-area-inset-bottom))] border-t bg-surface pb-[env(safe-area-inset-bottom)] text-surface-foreground md:hidden"
      >
        <BottomNavLinks items={nav} />
      </nav>
    </div>
  );
}

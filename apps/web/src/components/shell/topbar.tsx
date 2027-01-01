"use client";

import { ChevronDown, ChevronRight, Plus, Search as SearchIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import type { ComponentType } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { createComponentLoader } from "@/lib/component-loader";
import { isActive, type NavItem } from "@/lib/nav";
import { pageHref } from "@/lib/page-href";
import { AppUpdate } from "./app-update";
import { LazyMenu, type MenuTriggerProps } from "./lazy-menu";
import type { ShellPage } from "./nav-links";
import type { CreateAction, CreateMenuPanelProps } from "./shell-menus";

const panels = createComponentLoader<
  ComponentType<CreateMenuPanelProps & { trigger: MenuTriggerProps }>
>({ "create-menu": async () => (await import("./shell-menus")).CreateMenuPanel });
const loadCreateMenu = () => panels.load("create-menu");

interface Crumb {
  label: string;
  href?: string | undefined;
}

/** Where the person is: the section and, on a published page, its name. */
function useCrumbs(workspaceSlug: string, items: NavItem[], pages: readonly ShellPage[]): Crumb[] {
  const nav = useTranslations("nav");
  const t = useTranslations("shell");
  const pathname = usePathname();
  const page = pages.find((p) => pathname === pageHref(workspaceSlug, p.slug));
  if (page) return [{ label: t("groups.pages") }, { label: page.name }];
  const section = items.find((item) => isActive(item, pathname));
  if (section) {
    return [
      {
        label: nav(section.label),
        href: pathname === section.href ? undefined : section.href,
      },
    ];
  }
  return [];
}

/** The header of desktop and tablet: where you are, the search box and «Nuevo». */
export function Topbar({
  workspaceSlug,
  items,
  pages,
  actions,
  onSearch,
  mac,
}: {
  workspaceSlug: string;
  items: NavItem[];
  pages: readonly ShellPage[];
  actions: readonly CreateAction[];
  /** Opens «Buscar o ir a…». */
  onSearch: () => void;
  mac: boolean;
}) {
  const t = useTranslations("shell");
  const crumbs = useCrumbs(workspaceSlug, items, pages);
  return (
    <header className="sticky top-0 layer-nav hidden h-11.5 items-center gap-3 border-b bg-background pr-3 pl-7 md:flex md:group-has-[[data-full]]/app:hidden md:group-has-[[data-workbench]]/app:hidden">
      <nav aria-label={t("breadcrumb")} className="min-w-0 flex-1">
        <ol className="flex min-w-0 items-center gap-1.5 text-body">
          {crumbs.map((crumb, index) => (
            <li
              key={index === 0 ? "section" : "page"}
              className="flex min-w-0 items-center gap-1.5"
            >
              {index === 0 ? null : (
                <ChevronRight aria-hidden className="size-3.5 text-muted-foreground" />
              )}
              {crumb.href ? (
                <Link href={crumb.href} className="truncate text-muted-foreground hover:underline">
                  {crumb.label}
                </Link>
              ) : (
                <span
                  aria-current={index === crumbs.length - 1 ? "page" : undefined}
                  className={`truncate ${
                    index === crumbs.length - 1 ? "font-emphasis" : "text-muted-foreground"
                  }`}
                >
                  {crumb.label}
                </span>
              )}
            </li>
          ))}
        </ol>
      </nav>
      <button
        type="button"
        onClick={onSearch}
        aria-haspopup="dialog"
        className="flex h-control w-56 items-center gap-2 rounded-theme border bg-muted px-2 text-body text-muted-foreground hover:bg-accent lg:w-76"
      >
        <SearchIcon aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-left">{t("search.open")}</span>
        <kbd className="rounded-theme-small border bg-surface px-1 font-sans text-caption">
          {mac ? t("search.shortcutMac") : t("search.shortcut")}
        </kbd>
      </button>
      <AppUpdate />
      {actions.length === 0 ? null : (
        <LazyMenu
          load={loadCreateMenu}
          panelProps={{ actions }}
          noticePosition="top-full right-0 mt-2"
          trigger={{
            // The same text that is seen: whoever uses voice asks for it by what they read.
            "aria-label": t("create.label"),
            className: `${buttonSecondary} gap-1.5 shadow-raised`,
            children: (
              <>
                <Plus aria-hidden className="size-4" />
                <span>{t("create.label")}</span>
                <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
              </>
            ),
          }}
        />
      )}
    </header>
  );
}

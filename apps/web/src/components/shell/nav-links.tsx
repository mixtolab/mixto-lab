"use client";

import type { PageIcon } from "@mixto/core";
import { Database, Ellipsis, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import type { ComponentType, ReactNode } from "react";
import { PageTile } from "@/components/page-tile";
import { createComponentLoader } from "@/lib/component-loader";
import { isActive, isPhoneActive, type NavItem, phoneNav } from "@/lib/nav";
import { pageHref } from "@/lib/page-href";
import { NAV_ICONS } from "./icons";
import { LazyMenu, type MenuTriggerProps } from "./lazy-menu";
import { type LabelMode, labelClass } from "./menu-parts";
import type { SectionsMenuPanelProps } from "./shell-menus";

export interface ShellPage {
  slug: string;
  name: string;
  icon?: PageIcon | undefined;
  /** The person marked it (ADR 0299). */
  favorite?: boolean;
  /** It has changes that are not published. Only whoever edits pages receives it. */
  changed?: boolean;
}

/** Which part of the sidebar each section goes in. */
const GROUP_OF: Record<NavItem["id"], "main" | "data" | "bottom"> = {
  home: "main",
  pages: "main",
  connections: "data",
  datasets: "data",
  models: "data",
  settings: "bottom",
};

function itemClass(active: boolean): string {
  return `flex h-7.5 items-center gap-2 rounded-theme px-2 text-body motion-colors ${
    active
      ? "bg-sidebar-active font-emphasis text-surface-foreground shadow-raised ring-1 ring-inset ring-sidebar-active-border"
      : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
  }`;
}

function SideLink({
  href,
  label,
  active,
  labels,
  icon,
  note,
}: {
  href: string;
  label: string;
  active: boolean;
  labels: LabelMode;
  icon: ReactNode;
  /** What the dot at the end of the row says; without it, there is no dot. */
  note?: string | undefined;
}) {
  return (
    <li>
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        title={note === undefined ? label : `${label}. ${note}`}
        className={itemClass(active)}
      >
        {icon}
        <span className={labelClass(labels, "truncate")}>{label}</span>
        {note === undefined ? null : (
          <span
            aria-hidden
            className={labelClass(labels, "ml-auto size-1.5 shrink-0 rounded-pill bg-warning")}
          />
        )}
      </Link>
    </li>
  );
}

function SectionLink({ item, labels }: { item: NavItem; labels: LabelMode }) {
  const t = useTranslations("nav");
  const pathname = usePathname();
  const Icon = NAV_ICONS[item.icon];
  return (
    <SideLink
      href={item.href}
      label={t(item.label)}
      active={isActive(item, pathname)}
      labels={labels}
      icon={<Icon aria-hidden className="size-4 shrink-0 opacity-70" />}
    />
  );
}

function Group({
  title,
  labels,
  children,
}: {
  title: string;
  labels: LabelMode;
  children: ReactNode;
}) {
  return (
    <div className="mt-3.5 flex flex-col gap-0.5">
      <p className="flex h-6 items-center px-2 text-caption font-strong text-muted-foreground uppercase">
        <span className={labelClass(labels, "truncate")}>{title}</span>
      </p>
      <ul className="flex flex-col gap-0.5">{children}</ul>
    </div>
  );
}

/** How many pages are listed in the bar; the search box has them all. */
const SIDEBAR_PAGES = 12;

/**
 * The navigation of the sidebar (desktop and tablet): the grouped sections, the published pages
 * and, below, the settings.
 */
export function SideNav({
  workspaceSlug,
  items,
  pages,
  labels,
}: {
  workspaceSlug: string;
  items: NavItem[];
  pages: readonly ShellPage[];
  labels: LabelMode;
}) {
  const t = useTranslations("shell");
  const pathname = usePathname();
  const of = (group: (typeof GROUP_OF)[NavItem["id"]]) =>
    items.filter((item) => GROUP_OF[item.id] === group);
  const links = (list: NavItem[]) =>
    list.map((item) => <SectionLink key={item.id} item={item} labels={labels} />);
  const data = of("data");
  const bottom = of("bottom");
  // With favorites, the bar lists those; with none, the pages as they come (ADR 0299).
  const favorites = pages.filter((page) => page.favorite === true);
  const listed = favorites.length > 0 ? favorites : pages;
  return (
    <nav aria-label={t("mainNav")} className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 overflow-y-auto px-2 py-1">
        <ul className="flex flex-col gap-0.5">{links(of("main"))}</ul>
        {data.length === 0 ? null : (
          <Group title={t("groups.data")} labels={labels}>
            {links(data)}
          </Group>
        )}
        {listed.length === 0 ? null : (
          <Group
            title={t(favorites.length > 0 ? "groups.favorites" : "groups.pages")}
            labels={labels}
          >
            {listed.slice(0, SIDEBAR_PAGES).map((page) => {
              const href = pageHref(workspaceSlug, page.slug);
              return (
                <SideLink
                  key={page.slug}
                  href={href}
                  label={page.name}
                  active={pathname === href}
                  labels={labels}
                  icon={<PageTile slug={page.slug} icon={page.icon} />}
                  note={page.changed === true ? t("pageChanged") : undefined}
                />
              );
            })}
          </Group>
        )}
      </div>
      {bottom.length === 0 ? null : (
        <ul className="flex flex-col gap-0.5 border-t px-2 py-1.5">{links(bottom)}</ul>
      )}
    </nav>
  );
}

const panels = createComponentLoader<
  ComponentType<SectionsMenuPanelProps & { trigger: MenuTriggerProps }>
>({ "sections-menu": async () => (await import("./shell-menus")).SectionsMenuPanel });
const loadSections = () => panels.load("sections-menu");

/** A place of the bottom bar, link or menu button: icon over a short text, 44 px or more. */
function placeClass(active: boolean): string {
  return `flex flex-1 flex-col items-center justify-center gap-1 text-caption ${
    active ? "text-primary font-emphasis" : "text-muted-foreground"
  }`;
}

function Place({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
  return (
    <>
      <Icon aria-hidden className="size-5" />
      <span>{label}</span>
    </>
  );
}

/** The bottom bar of the phone: the places of `phoneNav`. */
export function BottomNavLinks({ items }: { items: NavItem[] }) {
  const t = useTranslations("nav");
  const shell = useTranslations("shell");
  const pathname = usePathname();
  return (
    <ul className="flex h-full items-stretch justify-around">
      {phoneNav(items).map((entry) => {
        if (entry.kind === "link") {
          const { item } = entry;
          const active = isPhoneActive(item, pathname);
          return (
            <li key={item.id} className="flex flex-1">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={placeClass(active)}
              >
                <Place icon={NAV_ICONS[item.icon]} label={t(item.label)} />
              </Link>
            </li>
          );
        }
        const label = entry.id === "data" ? shell("groups.data") : shell("more");
        const active = entry.items.some((item) => isActive(item, pathname));
        return (
          <li key={entry.id} className="flex flex-1">
            <LazyMenu
              load={loadSections}
              className="relative flex flex-1"
              panelProps={{ items: entry.items }}
              noticePosition="right-0 bottom-full mb-2"
              trigger={{
                "aria-label": label,
                className: placeClass(active),
                children: <Place icon={entry.id === "data" ? Database : Ellipsis} label={label} />,
              }}
            />
          </li>
        );
      })}
    </ul>
  );
}

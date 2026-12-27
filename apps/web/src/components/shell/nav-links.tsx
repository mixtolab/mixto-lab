"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { PageTile } from "@/components/page-tile";
import { isActive, type NavItem } from "@/lib/nav";
import { pageHref } from "@/lib/page-href";
import { NAV_ICONS } from "./icons";
import { type LabelMode, labelClass } from "./menu-parts";

export interface ShellPage {
  slug: string;
  name: string;
}

/** En qué parte de la barra lateral va cada sección. */
const GROUP_OF: Record<NavItem["id"], "main" | "data" | "bottom"> = {
  home: "main",
  pages: "main",
  connections: "data",
  datasets: "data",
  models: "data",
  settings: "bottom",
};

function itemClass(active: boolean): string {
  return `flex h-7.5 items-center gap-2 rounded-theme px-2 text-body ${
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
}: {
  href: string;
  label: string;
  active: boolean;
  labels: LabelMode;
  icon: ReactNode;
}) {
  return (
    <li>
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        title={label}
        className={itemClass(active)}
      >
        {icon}
        <span className={labelClass(labels, "truncate")}>{label}</span>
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

/** Cuántas páginas se listan en la barra; el buscador las tiene todas. */
const SIDEBAR_PAGES = 12;

/**
 * La navegación de la barra lateral (escritorio y tableta): las secciones agrupadas, las páginas
 * publicadas y, abajo, los ajustes.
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
  return (
    <nav aria-label={t("mainNav")} className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 overflow-y-auto px-2 py-1">
        <ul className="flex flex-col gap-0.5">{links(of("main"))}</ul>
        {data.length === 0 ? null : (
          <Group title={t("groups.data")} labels={labels}>
            {links(data)}
          </Group>
        )}
        {pages.length === 0 ? null : (
          <Group title={t("groups.pages")} labels={labels}>
            {pages.slice(0, SIDEBAR_PAGES).map((page) => {
              const href = pageHref(workspaceSlug, page.slug);
              return (
                <SideLink
                  key={page.slug}
                  href={href}
                  label={page.name}
                  active={pathname === href}
                  labels={labels}
                  icon={<PageTile slug={page.slug} />}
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

/** Enlaces de la barra inferior (teléfono): ícono y texto corto, área táctil de 44 px o más. */
export function BottomNavLinks({ items }: { items: NavItem[] }) {
  const t = useTranslations("nav");
  const pathname = usePathname();
  return (
    <ul className="flex h-full items-stretch justify-around">
      {items.map((item) => {
        const Icon = NAV_ICONS[item.icon];
        const active = isActive(item, pathname);
        return (
          <li key={item.id} className="flex flex-1">
            <Link
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`flex flex-1 flex-col items-center justify-center gap-1 text-caption ${
                active ? "text-primary font-emphasis" : "text-muted-foreground"
              }`}
            >
              <Icon aria-hidden className="size-5" />
              <span>{t(item.label)}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

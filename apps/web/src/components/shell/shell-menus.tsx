"use client";

/**
 * What of the shell menus uses Radix. Only `lazy-menu` loads it, when someone uses a menu: nothing
 * of this module travels in the initial load (ADR 0166).
 */
import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, Database, LayoutDashboard, Plug } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { isActive, type NavItem, workspaceHref } from "@/lib/nav";
import { AccountItem } from "./account-item";
import { NAV_ICONS } from "./icons";
import type { MenuTriggerProps } from "./lazy-menu";
import { Initial, menuContent, menuItem, menuLabel, menuSeparator } from "./menu-parts";
import { SignOutItem } from "./sign-out-item";
import type { Viewer } from "./user-menu";
import type { WorkspaceSummary } from "./workspace-switcher";

export interface UserMenuPanelProps {
  viewer: Viewer;
  /** Which way it opens: up from the foot of the sidebar, down from the top bar. */
  side: "top" | "bottom";
  accountHref: string;
}

export function UserMenuPanel({
  viewer,
  side,
  accountHref,
  trigger,
}: UserMenuPanelProps & { trigger: MenuTriggerProps }) {
  return (
    <Menu.Root defaultOpen>
      <Menu.Trigger {...trigger} />
      <Menu.Portal>
        <Menu.Content align="end" side={side} sideOffset={6} className={menuContent}>
          <div className="px-2 py-1.5">
            <p className="truncate text-body font-emphasis">{viewer.name}</p>
            <p className="truncate text-caption text-muted-foreground">{viewer.email}</p>
          </div>
          <Menu.Separator className={menuSeparator} />
          <AccountItem href={accountHref} />
          <SignOutItem />
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

export interface WorkspaceMenuPanelProps {
  current: WorkspaceSummary;
  workspaces: WorkspaceSummary[];
}

export function WorkspaceMenuPanel({
  current,
  workspaces,
  trigger,
}: WorkspaceMenuPanelProps & { trigger: MenuTriggerProps }) {
  const t = useTranslations("shell");
  return (
    <Menu.Root defaultOpen>
      <Menu.Trigger {...trigger} />
      <Menu.Portal>
        <Menu.Content align="start" sideOffset={6} className={menuContent}>
          <Menu.Label className={menuLabel}>{t("workspaces")}</Menu.Label>
          {workspaces.map((w) => {
            const isCurrent = w.slug === current.slug;
            return (
              <Menu.Item key={w.slug} asChild className={menuItem}>
                <Link href={workspaceHref(w.slug)} aria-current={isCurrent ? "true" : undefined}>
                  <Initial text={w.name} small />
                  <span className="min-w-0 flex-1 truncate">{w.name}</span>
                  {isCurrent ? (
                    <Check aria-label={t("currentWorkspace")} className="size-4" />
                  ) : null}
                </Link>
              </Menu.Item>
            );
          })}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** Something that can be created from «Nuevo», already filtered by permission. */
export interface CreateAction {
  id: "page" | "connection" | "dataset";
  href: string;
}

export interface CreateMenuPanelProps {
  actions: readonly CreateAction[];
}

const CREATE_ICONS = { page: LayoutDashboard, connection: Plug, dataset: Database } as const;

export function CreateMenuPanel({
  actions,
  trigger,
}: CreateMenuPanelProps & { trigger: MenuTriggerProps }) {
  const t = useTranslations("shell.create");
  return (
    <Menu.Root defaultOpen>
      <Menu.Trigger {...trigger} />
      <Menu.Portal>
        <Menu.Content align="end" sideOffset={6} className={menuContent}>
          {actions.map((action) => {
            const Icon = CREATE_ICONS[action.id];
            return (
              <Menu.Item key={action.id} asChild className={menuItem}>
                <Link href={action.href}>
                  <Icon aria-hidden className="size-4" />
                  {t(action.id)}
                </Link>
              </Menu.Item>
            );
          })}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

export interface SectionsMenuPanelProps {
  items: readonly NavItem[];
}

/** The sections behind a place of the phone's bottom bar (ADR 0296). */
export function SectionsMenuPanel({
  items,
  trigger,
}: SectionsMenuPanelProps & { trigger: MenuTriggerProps }) {
  const t = useTranslations("nav");
  const pathname = usePathname();
  return (
    <Menu.Root defaultOpen>
      <Menu.Trigger {...trigger} />
      <Menu.Portal>
        <Menu.Content align="end" side="top" sideOffset={6} className={menuContent}>
          {items.map((item) => {
            const Icon = NAV_ICONS[item.icon];
            return (
              <Menu.Item key={item.id} asChild className={menuItem}>
                <Link href={item.href} aria-current={isActive(item, pathname) ? "page" : undefined}>
                  <Icon aria-hidden className="size-4" />
                  {t(item.label)}
                </Link>
              </Menu.Item>
            );
          })}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

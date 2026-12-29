"use client";

/**
 * Lo que de los menús del armazón usa Radix. Solo `lazy-menu` lo carga, cuando alguien usa un
 * menú: nada de este módulo viaja en la carga inicial (ADR 0166).
 */
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  Check,
  Database,
  Languages,
  LayoutDashboard,
  Monitor,
  Moon,
  Plug,
  Sun,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useTransition } from "react";
import { setLocaleAction, setModeAction } from "@/app/actions/preferences";
import { LOCALES } from "@/i18n/locales";
import { MODES, type Mode } from "@/lib/mode";
import { isActive, type NavItem, workspaceHref } from "@/lib/nav";
import { AccountItem } from "./account-item";
import { NAV_ICONS } from "./icons";
import type { MenuTriggerProps } from "./lazy-menu";
import { Initial, menuContent, menuItem, menuLabel, menuSeparator } from "./menu-parts";
import { SignOutItem } from "./sign-out-item";
import type { Viewer } from "./user-menu";
import type { WorkspaceSummary } from "./workspace-switcher";

const MODE_ICONS = { light: Sun, dark: Moon, system: Monitor } as const;

export interface UserMenuPanelProps {
  viewer: Viewer;
  mode: Mode;
  /** Hacia dónde abre: arriba desde el pie de la barra lateral, abajo desde la barra superior. */
  side: "top" | "bottom";
  accountHref: string;
}

export function UserMenuPanel({
  viewer,
  mode,
  side,
  accountHref,
  trigger,
}: UserMenuPanelProps & { trigger: MenuTriggerProps }) {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const [, startTransition] = useTransition();

  function changeMode(next: string) {
    if (next === mode) return;
    // Se aplica al instante; la cookie hace que la próxima pintura del servidor salga igual.
    document.documentElement.dataset.mode = next;
    startTransition(async () => {
      await setModeAction(next);
      router.refresh();
    });
  }

  function changeLocale(next: string) {
    if (next === locale) return;
    startTransition(async () => {
      await setLocaleAction(next);
      router.refresh();
    });
  }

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
          <Menu.Label className={menuLabel}>{t("mode.label")}</Menu.Label>
          <Menu.RadioGroup value={mode} onValueChange={changeMode}>
            {MODES.map((m) => {
              const Icon = MODE_ICONS[m];
              return (
                <Menu.RadioItem key={m} value={m} className={menuItem}>
                  <Icon aria-hidden className="size-4" />
                  <span className="flex-1">{t(`mode.${m}`)}</span>
                  <Menu.ItemIndicator>
                    <Check aria-hidden className="size-4" />
                  </Menu.ItemIndicator>
                </Menu.RadioItem>
              );
            })}
          </Menu.RadioGroup>
          <Menu.Separator className={menuSeparator} />
          <Menu.Label className={menuLabel}>{t("locale.label")}</Menu.Label>
          <Menu.RadioGroup value={locale} onValueChange={changeLocale}>
            {LOCALES.map((l) => (
              <Menu.RadioItem key={l} value={l} lang={l} className={menuItem}>
                <Languages aria-hidden className="size-4" />
                <span className="flex-1">{t(`locale.${l}`)}</span>
                <Menu.ItemIndicator>
                  <Check aria-hidden className="size-4" />
                </Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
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

/** Algo que se puede crear desde «Nuevo», ya filtrado por permiso. */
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

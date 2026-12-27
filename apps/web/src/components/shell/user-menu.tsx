"use client";

import { ChevronsUpDown } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ComponentType } from "react";
import { createComponentLoader } from "@/lib/component-loader";
import { LazyMenu, type MenuTriggerProps } from "./lazy-menu";
import { Initial, type LabelMode, labelClass } from "./menu-parts";
import type { UserMenuPanelProps } from "./shell-menus";

export interface Viewer {
  name: string;
  email: string;
}

const panels = createComponentLoader<
  ComponentType<UserMenuPanelProps & { trigger: MenuTriggerProps }>
>({ "user-menu": async () => (await import("./shell-menus")).UserMenuPanel });
const loadPanel = () => panels.load("user-menu");

/** Menú de la cuenta: quién está dentro, modo de color, idioma, la cuenta y la salida. */
export function UserMenu({
  viewer,
  mode,
  labels,
  side,
  accountHref,
}: UserMenuPanelProps & { labels: LabelMode }) {
  const t = useTranslations("shell");
  return (
    <LazyMenu
      load={loadPanel}
      panelProps={{ viewer, mode, side, accountHref }}
      noticePosition={side === "top" ? "bottom-full left-0 mb-2" : "top-full right-0 mt-2"}
      trigger={{
        "aria-label": t("userMenu"),
        className:
          "flex h-touch w-full min-w-0 items-center gap-2 rounded-theme px-2 text-left hover:bg-accent hover:text-accent-foreground",
        children: (
          <>
            <Initial text={viewer.name || viewer.email} small person />
            <span className={labelClass(labels, "min-w-0 flex-1 truncate text-body")}>
              {viewer.name || viewer.email}
            </span>
            {labels === "never" ? null : (
              <ChevronsUpDown
                aria-hidden
                className={labelClass(labels, "size-4 shrink-0 text-muted-foreground")}
              />
            )}
          </>
        ),
      }}
    />
  );
}

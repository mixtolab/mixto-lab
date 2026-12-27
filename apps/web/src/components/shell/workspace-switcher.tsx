"use client";

import { ChevronsUpDown } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ComponentType } from "react";
import { createComponentLoader } from "@/lib/component-loader";
import { LazyMenu, type MenuTriggerProps } from "./lazy-menu";
import { Initial, type LabelMode, labelClass } from "./menu-parts";
import type { WorkspaceMenuPanelProps } from "./shell-menus";

export interface WorkspaceSummary {
  slug: string;
  name: string;
}

const panels = createComponentLoader<
  ComponentType<WorkspaceMenuPanelProps & { trigger: MenuTriggerProps }>
>({ "workspace-menu": async () => (await import("./shell-menus")).WorkspaceMenuPanel });
const loadPanel = () => panels.load("workspace-menu");

/** Selector de espacio de trabajo. Sin texto muestra solo la inicial (barra plegada). */
export function WorkspaceSwitcher({
  current,
  workspaces,
  labels,
  compact = false,
}: WorkspaceMenuPanelProps & {
  labels: LabelMode;
  /** En la barra lateral va en una fila baja, con la inicial chica. */
  compact?: boolean;
}) {
  const t = useTranslations("shell");
  return (
    <LazyMenu
      load={loadPanel}
      panelProps={{ current, workspaces }}
      noticePosition="top-full left-0 mt-2"
      trigger={{
        "aria-label": t("switchWorkspace"),
        className: `flex w-full min-w-0 items-center gap-2 rounded-theme text-left hover:bg-accent hover:text-accent-foreground ${
          compact ? "h-7.5 px-1.5" : "h-touch px-2"
        }`,
        children: (
          <>
            <Initial text={current.name} small={compact} />
            <span className={labelClass(labels, "min-w-0 flex-1 truncate text-body font-strong")}>
              {current.name}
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

"use client";

/**
 * A shell menu whose code does not travel in the initial load (ADR 0166). Until someone uses it, it
 * is a button of its own; on bringing the pointer or focus near the code is requested, and on
 * activating it it is swapped for the real menu, already open. `createComponentLoader` cuts the
 * load. If it does not arrive (for example, a tab opened before a deployment asks for a chunk that
 * is no longer there), it is said and reloading is offered: «Salir» only exists inside the menu.
 */
import { useTranslations } from "next-intl";
import { type ComponentType, type ReactNode, useRef, useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { menuContent } from "./menu-parts";

/** What the button that opens the menu carries, before and after loading it. */
export interface MenuTriggerProps {
  readonly "aria-label": string;
  readonly className: string;
  readonly children: ReactNode;
}

export function LazyMenu<Props extends object>({
  load,
  trigger,
  panelProps,
  noticePosition,
  className = "relative",
}: {
  load: () => Promise<ComponentType<Props & { trigger: MenuTriggerProps }>>;
  trigger: MenuTriggerProps;
  panelProps: Props;
  /** Where the notice that it could not be opened stays, relative to the button. */
  noticePosition: string;
  /** The box around the button before the menu loads: it has to stretch what the button does. */
  className?: string;
}) {
  const t = useTranslations("shell");
  const [Panel, setPanel] = useState<ComponentType<Props & { trigger: MenuTriggerProps }>>();
  const [status, setStatus] = useState<"idle" | "opening" | "failed">("idle");
  /**
   * They still want to open it: if they went elsewhere while it was loading, it is not opened on
   * top of them.
   */
  const wanted = useRef(false);

  if (Panel) return <Panel {...panelProps} trigger={trigger} />;

  // Loading ahead warns of nothing: if it fails, it will be said on activating it.
  const preload = () => void load().catch(() => {});
  const open = () => {
    wanted.current = true;
    setStatus("opening");
    load().then(
      (loaded) => {
        if (wanted.current) setPanel(() => loaded);
      },
      (error: unknown) => {
        console.warn(error);
        if (wanted.current) setStatus("failed");
      },
    );
  };
  const cancel = () => {
    wanted.current = false;
    setStatus("idle");
  };

  return (
    <div className={className}>
      <button
        type="button"
        {...trigger}
        aria-haspopup="menu"
        aria-expanded={false}
        aria-busy={status === "opening" || undefined}
        onPointerEnter={preload}
        onFocus={preload}
        onClick={open}
        onBlur={() => {
          if (status === "opening") cancel();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") cancel();
          if (event.key === "ArrowDown") {
            event.preventDefault();
            open();
          }
        }}
      />
      {status === "failed" ? (
        <div
          role="alert"
          className={`absolute ${noticePosition} flex flex-col gap-2 ${menuContent}`}
        >
          <p className="px-2 pt-1 text-body">{t("menuFailed")}</p>
          <button
            type="button"
            className={buttonSecondary}
            onClick={() => window.location.reload()}
          >
            {t("reload")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

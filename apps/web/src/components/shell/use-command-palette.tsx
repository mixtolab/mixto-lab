"use client";

/**
 * El buscador de «Buscar o ir a…» visto desde el armazón: lo abren el botón del encabezado, el de
 * la barra del teléfono y el atajo (⌘ K en Mac, Ctrl K en el resto). Hay uno solo, y su código no
 * viaja en la carga inicial (ADR 0166).
 */
import { useTranslations } from "next-intl";
import { type ComponentType, type ReactNode, useCallback, useEffect, useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { createComponentLoader } from "@/lib/component-loader";
import { type NavItem, workspaceHref } from "@/lib/nav";
import type { PaletteProps } from "./command-palette";
import { menuContent } from "./menu-parts";
import type { ShellPage } from "./nav-links";
import type { CreateAction } from "./shell-menus";

const palettes = createComponentLoader<ComponentType<PaletteProps>>({
  "command-palette": async () => (await import("./command-palette")).CommandPalette,
});

export function useCommandPalette({
  workspaceSlug,
  items,
  pages,
  actions,
}: {
  workspaceSlug: string;
  items: NavItem[];
  pages: readonly ShellPage[];
  actions: readonly CreateAction[];
}): { show: () => void; mac: boolean; palette: ReactNode } {
  const t = useTranslations("shell");
  const [Palette, setPalette] = useState<ComponentType<PaletteProps>>();
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [mac, setMac] = useState(false);

  const show = useCallback(() => {
    setOpen(true);
    setFailed(false);
    palettes.load("command-palette").then(
      (loaded) => setPalette(() => loaded),
      (error: unknown) => {
        console.warn(error);
        setFailed(true);
      },
    );
  }, []);

  useEffect(() => {
    const apple = /mac|iphone|ipad/i.test(navigator.platform);
    setMac(apple);
    function onKey(event: KeyboardEvent) {
      // Un editor que ya usa la combinación la marca como atendida: no se le quita.
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      // En Mac, Control K borra hasta el final de la línea en un campo de texto: ahí solo es ⌘ K.
      const modifier = apple ? event.metaKey : event.ctrlKey;
      if (!modifier || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      show();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [show]);

  const canSearchDatasets = items.some((item) => item.id === "datasets");

  const palette = (
    <>
      {Palette ? (
        <Palette
          open={open}
          onOpenChange={setOpen}
          workspaceSlug={workspaceSlug}
          items={items}
          pages={pages}
          actions={actions}
          datasetsHref={canSearchDatasets ? workspaceHref(workspaceSlug, "/datasets") : undefined}
        />
      ) : null}
      {failed ? (
        <div
          role="alert"
          className={`fixed top-14 right-2 layer-popover flex flex-col gap-2 ${menuContent}`}
        >
          <p className="px-2 pt-1 text-body">{t("menuFailed")}</p>
          <button type="button" className={buttonSecondary} onClick={() => location.reload()}>
            {t("reload")}
          </button>
        </div>
      ) : null}
    </>
  );

  return { show, mac, palette };
}

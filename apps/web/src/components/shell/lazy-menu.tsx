"use client";

/**
 * Un menú del armazón cuyo código no viaja en la carga inicial (ADR 0166). Hasta que alguien lo
 * usa es un botón propio; al acercar el puntero o el foco se pide el código, y al activarlo se
 * cambia por el menú de verdad, ya abierto. La carga la corta `createComponentLoader`. Si no
 * llega (por ejemplo, una pestaña abierta antes de un despliegue pide un trozo que ya no está),
 * se dice y se ofrece recargar: «Salir» solo existe dentro del menú.
 */
import { useTranslations } from "next-intl";
import { type ComponentType, type ReactNode, useRef, useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { menuContent } from "./menu-parts";

/** Lo que lleva el botón que abre el menú, antes y después de cargarlo. */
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
  /** Dónde queda el aviso de que no se pudo abrir, respecto del botón. */
  noticePosition: string;
  /** The box around the button before the menu loads: it has to stretch what the button does. */
  className?: string;
}) {
  const t = useTranslations("shell");
  const [Panel, setPanel] = useState<ComponentType<Props & { trigger: MenuTriggerProps }>>();
  const [status, setStatus] = useState<"idle" | "opening" | "failed">("idle");
  /** Sigue queriendo abrirlo: si se fue a otra parte mientras cargaba, no se le abre encima. */
  const wanted = useRef(false);

  if (Panel) return <Panel {...panelProps} trigger={trigger} />;

  // Adelantar la carga no avisa nada: si falla, se dirá al activarlo.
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

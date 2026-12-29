"use client";

/**
 * Pestañas propias (patrón de pestañas de ARIA): una sola entra en el orden del Tab, las flechas,
 * Inicio y Fin cambian de pestaña y la eligen al moverse. No usan la librería: la suya escribe
 * atributos `style` en el HTML del servidor, que la política de contenido bloquea (ADR 0161).
 */
import { type ReactNode, useId, useRef, useState } from "react";
import { tabItemClass } from "./classes";
import { cn } from "./cn";
import { nextTab } from "./tabs-keys";

export interface TabItem {
  id: string;
  label: string;
  content: ReactNode;
  disabled?: boolean;
}

export function Tabs({
  label,
  items,
  value,
  onValueChange,
  sticky = false,
}: {
  /** El nombre de la barra, para el lector de pantalla. */
  label: string;
  items: readonly TabItem[];
  value?: string;
  onValueChange?: (id: string) => void;
  /** La barra queda fija arriba al desplazar la página, mientras su contenido se ve. */
  sticky?: boolean;
}) {
  const base = useId();
  const [own, setOwn] = useState<string | undefined>(undefined);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const wanted = value ?? own;
  // Si la elegida ya no está o quedó deshabilitada, se muestra la primera que se puede elegir.
  const selected =
    items.find((item) => item.id === wanted && !item.disabled) ??
    items.find((item) => !item.disabled);

  const choose = (id: string) => {
    setOwn(id);
    onValueChange?.(id);
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div
        role="tablist"
        aria-label={label}
        className={cn(
          "flex gap-1 overflow-x-auto border-b",
          // Debajo del encabezado fijo de la app, si lo hay (`--mx-sticky-top`).
          sticky && "sticky top-[var(--mx-sticky-top,0px)] layer-sticky bg-background",
        )}
      >
        {items.map((item, index) => (
          <button
            key={item.id}
            ref={(element) => {
              if (element) buttons.current.set(item.id, element);
              else buttons.current.delete(item.id);
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${item.id}`}
            aria-selected={item.id === selected?.id}
            aria-controls={`${base}-panel-${item.id}`}
            tabIndex={item.id === selected?.id ? 0 : -1}
            disabled={item.disabled}
            onClick={() => choose(item.id)}
            onKeyDown={(event) => {
              const to = nextTab(
                event.key,
                index,
                items.map((each) => !each.disabled),
              );
              const target = to === null ? undefined : items[to];
              if (!target) return;
              event.preventDefault();
              choose(target.id);
              buttons.current.get(target.id)?.focus();
            }}
            className={tabItemClass(item.id === selected?.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {items.map((item) => (
        <div
          key={item.id}
          role="tabpanel"
          id={`${base}-panel-${item.id}`}
          aria-labelledby={`${base}-tab-${item.id}`}
          hidden={item.id !== selected?.id}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: el patrón de pestañas pide llegar al panel con Tab
          tabIndex={0}
          className="text-body"
        >
          {item.id === selected?.id ? item.content : null}
        </div>
      ))}
    </div>
  );
}

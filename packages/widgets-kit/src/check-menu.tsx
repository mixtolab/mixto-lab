"use client";

/**
 * Un menú de casillas (ADR 0191): la tabla lo usa para elegir qué columnas se ven. Es el menú de
 * `@mixto/ui` con casillas en vez de acciones: se abre con su botón, se recorre con las flechas,
 * se cierra con Escape o con un clic afuera y devuelve el foco al botón. Marcar una casilla no lo
 * cierra, para poder cambiar varias de una vez.
 */

import { buttonClass, menuContentClass, menuItemClass } from "@mixto/ui";
import * as Radix from "@radix-ui/react-dropdown-menu";
import type { ReactNode } from "react";

export type CheckMenuItem = {
  readonly id: string;
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
};

/** La marca de una casilla marcada: un dibujo, del color del texto sobre el primario del tema. */
function Mark() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="size-4 fill-none stroke-current stroke-(length:--mx-stroke-icon)"
    >
      <path d="M3.5 8.5l3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CheckMenu({
  label,
  items,
  onCheckedChange,
  trigger,
}: {
  /** El nombre del botón que lo abre, ya traducido. */
  label: string;
  items: readonly CheckMenuItem[];
  onCheckedChange: (id: string, checked: boolean) => void;
  /** El botón con otro aspecto (una ficha de filtro). Sin él, el botón secundario con `label`. */
  trigger?: { readonly className: string; readonly content: ReactNode } | undefined;
}) {
  return (
    <Radix.Root modal={false}>
      <Radix.Trigger className={trigger?.className ?? buttonClass("secondary")}>
        {trigger?.content ?? label}
      </Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className={`${menuContentClass} max-h-64 overflow-auto`}
        >
          {items.map((item) => (
            <Radix.CheckboxItem
              key={item.id}
              checked={item.checked}
              disabled={item.disabled ?? false}
              onCheckedChange={(checked) => onCheckedChange(item.id, checked)}
              // Marcar no cierra el menú: se pueden cambiar varias seguidas.
              onSelect={(event) => event.preventDefault()}
              className={`group ${menuItemClass}`}
            >
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-theme-small border-(length:--mx-border-thin) border-input-border bg-background text-primary-foreground group-data-[state=checked]:border-primary group-data-[state=checked]:bg-primary">
                <Radix.ItemIndicator>
                  <Mark />
                </Radix.ItemIndicator>
              </span>
              {item.label}
            </Radix.CheckboxItem>
          ))}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

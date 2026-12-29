"use client";

/**
 * Un cuadro chico que se abre desde su botón, para lo que no cabe en un menú: campos de texto,
 * números o fechas. Se cierra con Escape o con un clic afuera y devuelve el foco al botón.
 */
import * as Radix from "@radix-ui/react-popover";
import type { ReactElement, ReactNode } from "react";
import { popoverContentClass, popoverMenuClass } from "./classes";

export function Popover({
  trigger,
  label,
  children,
  open,
  onOpenChange,
  align = "start",
  menu = false,
}: {
  /** Un solo botón. */
  trigger: ReactElement;
  /** El nombre del cuadro, ya traducido. */
  label: string;
  children: ReactNode;
  /** Abierto o no, cuando lo decide quien lo usa (por ejemplo, para cerrarlo al elegir). */
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  align?: "start" | "end";
  /** El cuadro es una lista de opciones: lleva el relleno de un menú. */
  menu?: boolean;
}) {
  return (
    <Radix.Root
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange === undefined ? {} : { onOpenChange })}
    >
      <Radix.Trigger asChild>{trigger}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          align={align}
          sideOffset={4}
          collisionPadding={8}
          aria-label={label}
          className={menu ? popoverMenuClass : popoverContentClass}
        >
          {children}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

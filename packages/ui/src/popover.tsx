"use client";

/**
 * Un cuadro chico que se abre desde su botón, para lo que no cabe en un menú: campos de texto,
 * números o fechas. Se cierra con Escape o con un clic afuera y devuelve el foco al botón.
 */
import * as Radix from "@radix-ui/react-popover";
import type { ReactElement, ReactNode } from "react";
import { popoverContentClass } from "./classes";

export function Popover({
  trigger,
  label,
  children,
}: {
  /** Un solo botón. */
  trigger: ReactElement;
  /** El nombre del cuadro, ya traducido. */
  label: string;
  children: ReactNode;
}) {
  return (
    <Radix.Root>
      <Radix.Trigger asChild>{trigger}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          aria-label={label}
          className={popoverContentClass}
        >
          {children}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

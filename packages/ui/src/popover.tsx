"use client";

/**
 * A small box that opens from its button, for what does not fit in a menu: text, number or date
 * fields. It closes with Escape or a click outside and returns focus to the button.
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
  /** A single button. */
  trigger: ReactElement;
  /** The name of the box, already translated. */
  label: string;
  children: ReactNode;
  /** Open or not, when whoever uses it decides (for example, to close it on choosing). */
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  align?: "start" | "end";
  /** The box is a list of options: it takes the padding of a menu. */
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

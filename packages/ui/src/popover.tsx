"use client";

/**
 * A small box that opens from its button, for what does not fit in a menu: text, number or date
 * fields. It closes with Escape or a click outside and returns focus to the button.
 */
import * as Radix from "@radix-ui/react-popover";
import type { ReactElement, ReactNode, RefObject } from "react";
import { popoverContentClass, popoverMenuClass } from "./classes";

export function Popover({
  trigger,
  anchor,
  label,
  children,
  open,
  onOpenChange,
  returnsTo,
  align = "start",
  menu = false,
}: {
  /** A single button. */
  trigger?: ReactElement;
  /**
   * Instead of a button, what it opens beside: one of the many marks of a drawing. Whoever uses it
   * says with `open` when, and the focus goes back to it.
   */
  anchor?: RefObject<(Element & { focus(): void }) | null>;
  /** The name of the box, already translated. */
  label: string;
  children: ReactNode;
  /** Open or not, when whoever uses it decides (for example, to close it on choosing). */
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** Where the focus goes on closing, if it is not its button: what comes after in the same task. */
  returnsTo?: (() => HTMLElement | null) | undefined;
  align?: "start" | "end";
  /** The box is a list of options: it takes the padding of a menu. */
  menu?: boolean;
}) {
  return (
    <Radix.Root
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange === undefined ? {} : { onOpenChange })}
    >
      {trigger ? <Radix.Trigger asChild>{trigger}</Radix.Trigger> : null}
      {anchor ? <Radix.Anchor virtualRef={anchor as RefObject<Element>} /> : null}
      <Radix.Portal>
        <Radix.Content
          align={align}
          sideOffset={4}
          collisionPadding={8}
          aria-label={label}
          onCloseAutoFocus={(event: Event) => {
            const next = returnsTo?.() ?? anchor?.current;
            if (!next) return;
            event.preventDefault();
            next.focus();
          }}
          className={menu ? popoverMenuClass : popoverContentClass}
        >
          {children}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

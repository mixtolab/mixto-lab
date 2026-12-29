"use client";

/**
 * A menu of checkboxes (ADR 0191): the table uses it to choose which columns are seen. It is the
 * menu of `@mixto/ui` with checkboxes instead of actions: it opens with its button, is walked with
 * the arrows, closes with Escape or a click outside and returns focus to the button. Checking a box
 * does not close it, so that several can be changed at once.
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

/** The mark of a checked box: a drawing, in the text color on the theme's primary. */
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
  /** The name of the button that opens it, already translated. */
  label: string;
  items: readonly CheckMenuItem[];
  onCheckedChange: (id: string, checked: boolean) => void;
  /**
   * The button with another look (a filter chip). Without it, the secondary button with `label`.
   */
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
              // Checking does not close the menu: several can be changed in a row.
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

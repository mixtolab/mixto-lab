"use client";

import * as Radix from "@radix-ui/react-dropdown-menu";
import type { ReactElement } from "react";
import { menuContentClass, menuItemClass, menuLabelClass, menuSeparatorClass } from "./classes";
import { cn } from "./cn";

export type MenuEntry =
  | {
      kind?: "item";
      id: string;
      label: string;
      onSelect: () => void;
      disabled?: boolean;
      danger?: boolean;
    }
  | { kind: "separator"; id: string }
  | { kind: "label"; id: string; label: string };

/** A menu of actions. It is walked with the arrows, closes with Escape and returns focus. */
export function Menu({ trigger, items }: { trigger: ReactElement; items: readonly MenuEntry[] }) {
  return (
    <Radix.Root>
      <Radix.Trigger asChild>{trigger}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className={menuContentClass}
        >
          {items.map((entry) => {
            if (entry.kind === "separator") {
              return <Radix.Separator key={entry.id} className={menuSeparatorClass} />;
            }
            if (entry.kind === "label") {
              return (
                <Radix.Label key={entry.id} className={menuLabelClass}>
                  {entry.label}
                </Radix.Label>
              );
            }
            return (
              <Radix.Item
                key={entry.id}
                disabled={entry.disabled ?? false}
                onSelect={entry.onSelect}
                className={cn(menuItemClass, entry.danger && "text-danger")}
              >
                {entry.label}
              </Radix.Item>
            );
          })}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

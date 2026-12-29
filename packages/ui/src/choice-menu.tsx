"use client";

/**
 * Choosing a single thing from a list, with the look of the app and not the browser's: a button
 * that says what is chosen and opens a menu. It is walked with the arrows, closes with Escape and
 * returns focus. It serves where a `<select>` used to go in a toolbar.
 */
import * as Radix from "@radix-ui/react-dropdown-menu";
import { chipClass, menuContentClass, menuItemClass } from "./classes";
import { Icon } from "./icons";

export interface Choice {
  readonly value: string;
  readonly label: string;
}

export function ChoiceMenu({
  label,
  value,
  options,
  onChange,
  showLabel = false,
}: {
  /** What is chosen, already translated: it goes in the button's name. */
  label: string;
  value: string;
  options: readonly Choice[];
  onChange: (value: string) => void;
  /**
   * The button also says what is being chosen, when what is chosen does not tell it alone (the
   * order).
   */
  showLabel?: boolean;
}) {
  const chosen = options.find((option) => option.value === value);
  const text = chosen?.label ?? label;
  const named = `${label}: ${text}`;
  return (
    <Radix.Root modal={false}>
      <Radix.Trigger aria-label={named} className={chipClass(value !== "")}>
        <span className="min-w-0 truncate">{showLabel ? named : text}</span>
        <Icon name="expand" className="size-4 text-muted-foreground" />
      </Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          aria-label={label}
          className={`${menuContentClass} max-h-64 overflow-auto`}
        >
          <Radix.RadioGroup value={value} onValueChange={onChange}>
            {options.map((option) => (
              <Radix.RadioItem key={option.value} value={option.value} className={menuItemClass}>
                <span className="inline-flex size-4 shrink-0 items-center justify-center">
                  <Radix.ItemIndicator>
                    <Icon name="check" />
                  </Radix.ItemIndicator>
                </span>
                {option.label}
              </Radix.RadioItem>
            ))}
          </Radix.RadioGroup>
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

"use client";

/** One of a few options, chosen from a part of the strip: it is walked with the arrows and closes with Escape. */
import * as Menu from "@radix-ui/react-dropdown-menu";
import { ChevronDown } from "lucide-react";
import { stripChip } from "./strip";

export function StripMenu<Value extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: Value;
  options: readonly { readonly value: Value; readonly label: string; readonly sign?: string }[];
  onChange: (value: Value) => void;
}) {
  const chosen = options.find((one) => one.value === value)?.label ?? "";
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger aria-label={`${label}: ${chosen}`} className={stripChip}>
        {chosen}
        <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          aria-label={label}
          className="motion-menu layer-popover min-w-48 rounded-theme-large border bg-menu p-1 text-support text-menu-foreground shadow-floating"
        >
          <Menu.RadioGroup
            value={value}
            onValueChange={(next) => {
              const option = options.find((one) => one.value === next);
              if (option !== undefined) onChange(option.value);
            }}
          >
            {options.map((option) => (
              <Menu.RadioItem
                key={option.value}
                value={option.value}
                className="flex min-h-control cursor-pointer select-none items-center gap-2 rounded-theme px-2 outline-none data-[highlighted]:bg-accent data-[state=checked]:font-emphasis data-[highlighted]:text-accent-foreground"
              >
                <span className="flex-1">{option.label}</span>
                {option.sign === undefined ? null : (
                  <span aria-hidden className="font-regular text-muted-foreground">
                    {option.sign}
                  </span>
                )}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

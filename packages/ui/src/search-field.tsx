"use client";

/**
 * The light search of a bar: the magnifying glass inside the field and no visible label (whoever
 * does not see it hears the name). It filters as you type; it has no «Buscar» button.
 *
 * The width it takes within a row is set by each bar with `className`: the piece does not know it,
 * because in a column the same rule would govern the height.
 */
import type { ComponentProps } from "react";
import { inputClass } from "./classes";
import { cn } from "./cn";
import { Icon } from "./icons";

export function SearchField({
  label,
  className,
  ...props
}: Omit<ComponentProps<"input">, "type" | "aria-label"> & { label: string }) {
  return (
    <div className={cn("min-w-0 max-w-80", className)}>
      {/* The magnifying glass is placed in a box as tall as the field, however tall the piece is. */}
      <div className="relative flex">
        <Icon
          name="search"
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <input
          placeholder={label}
          {...props}
          type="search"
          aria-label={label}
          className={cn(inputClass, "min-w-0 pl-9")}
        />
      </div>
    </div>
  );
}

"use client";

/**
 * The chip of a page filter (ADR 0292): a button as tall as a field that says what it filters and
 * what is chosen, and opens a box with the options. Several chips go in a row under the title, as
 * in the sample approved on 26-Dec-2026.
 */
import { chipClass, Icon, Popover } from "@mixto/ui";
import type { ReactNode } from "react";

export function FilterChip({
  label,
  showLabel,
  value,
  detail,
  open,
  onOpenChange,
  lead,
  menu,
  children,
}: {
  /**
   * What it filters: the variable's label, already translated. It always goes in the button's name.
   */
  readonly label: string;
  /** Whether the label is also seen, before what is chosen. */
  readonly showLabel: boolean;
  /** What is chosen, already written for the person. */
  readonly value: string;
  /** What clarifies what is chosen, in a muted tone: the dates of a period. */
  readonly detail?: string | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** What goes before the text: an icon. */
  readonly lead?: ReactNode;
  /** The box is a list of options. */
  readonly menu?: boolean;
  /** What the box holds. */
  readonly children: ReactNode;
}) {
  return (
    <Popover
      label={label}
      open={open}
      onOpenChange={onOpenChange}
      {...(menu === undefined ? {} : { menu })}
      trigger={
        <button
          type="button"
          aria-label={`${label}: ${value}${detail ? `, ${detail}` : ""}`}
          className={`${chipClass(false, "default")} min-w-0 self-start`}
        >
          {lead}
          {showLabel ? (
            <span className="shrink-0 font-regular text-muted-foreground">{label}</span>
          ) : null}
          <span className="numeric min-w-0 truncate font-emphasis">{value}</span>
          {detail ? (
            <span className="numeric min-w-0 truncate font-regular text-muted-foreground">
              {detail}
            </span>
          ) : null}
          <Icon name="expand" className="size-3.5 shrink-0" />
        </button>
      }
    >
      {children}
    </Popover>
  );
}

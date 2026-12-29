"use client";

/** Table primitives: the browser's `<table>`, with the look of the theme. */
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";
import { Icon } from "./icons";

export type SortDirection = "ascending" | "descending" | "none";

/**
 * The table goes in a box that scrolls sideways. The box can be focused and has a name, so that the
 * columns that do not fit are reached with the keyboard.
 */
export function Table({ label, className, ...props }: ComponentProps<"table"> & { label: string }) {
  return (
    <section
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a box with scrolling is operated with the keyboard
      tabIndex={0}
      className="w-full min-w-0 overflow-x-auto rounded-theme border"
    >
      <table
        {...props}
        aria-label={label}
        className={cn("w-full border-collapse text-body", className)}
      />
    </section>
  );
}

export function TableHead(props: ComponentProps<"thead">) {
  return (
    <thead
      {...props}
      className={cn("bg-table-header text-table-header-foreground", props.className)}
    />
  );
}

export function TableBody(props: ComponentProps<"tbody">) {
  return <tbody {...props} />;
}

export function TableRow({
  selected,
  className,
  ...props
}: ComponentProps<"tr"> & { selected?: boolean }) {
  return (
    <tr
      {...props}
      data-selected={selected || undefined}
      className={cn(
        "h-table-row border-b last:border-b-0 data-selected:bg-accent data-selected:text-accent-foreground",
        className,
      )}
    />
  );
}

/** A header. With `onSort` it is a button and says how the column is sorted. */
export function TableHeader({
  numeric,
  sort,
  onSort,
  quiet = false,
  lead,
  className,
  children,
  ...props
}: ComponentProps<"th"> & {
  numeric?: boolean;
  sort?: SortDirection;
  onSort?: () => void;
  /** Show the «unsorted» arrows only when the column is reached (hover, focus or touch). */
  quiet?: boolean;
  /** A control before the name, outside the sort button (the «all» checkbox). */
  lead?: ReactNode;
}) {
  const content = onSort ? (
    <button
      type="button"
      onClick={onSort}
      className={cn("inline-flex min-h-control items-center gap-1", numeric && "flex-row-reverse")}
    >
      {children}
      <Icon
        name={sort === "ascending" ? "arrowUp" : sort === "descending" ? "arrowDown" : "unsorted"}
        className={cn(
          "size-4",
          quiet &&
            (sort ?? "none") === "none" &&
            "opacity-0 group-focus-within/header:opacity-100 group-hover/header:opacity-100 pointer-coarse:opacity-100",
        )}
      />
    </button>
  ) : (
    children
  );
  return (
    <th
      scope="col"
      {...props}
      aria-sort={onSort ? (sort ?? "none") : undefined}
      className={cn(
        "group/header whitespace-nowrap px-cell-x text-caption font-emphasis",
        numeric ? "text-right" : "text-left",
        className,
      )}
    >
      {lead ? (
        // In a number column the checkbox stays on the left and the name over its figures.
        <span
          className={cn("items-center gap-2", numeric ? "flex justify-between" : "inline-flex")}
        >
          {lead}
          {content}
        </span>
      ) : (
        content
      )}
    </th>
  );
}

export function TableCell({
  numeric,
  className,
  ...props
}: ComponentProps<"td"> & { numeric?: boolean }) {
  return <td {...props} className={cn("px-cell-x", numeric && "numeric text-right", className)} />;
}

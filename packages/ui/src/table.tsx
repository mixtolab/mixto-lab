"use client";

/** Primitivas de tabla: el `<table>` del navegador, con el aspecto del tema. */
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";
import { Icon } from "./icons";

export type SortDirection = "ascending" | "descending" | "none";

/**
 * La tabla va en una caja que se desplaza de lado. La caja se puede enfocar y tiene nombre, para
 * que con teclado se llegue a las columnas que no caben.
 */
export function Table({ label, className, ...props }: ComponentProps<"table"> & { label: string }) {
  return (
    <section
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: una caja con desplazamiento se opera con teclado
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

/** Un encabezado. Con `onSort` es un botón y dice cómo está ordenada la columna. */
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
  /** Un control antes del nombre, fuera del botón de ordenar (la casilla de «todas»). */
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
        // En una columna de números la casilla queda a la izquierda y el nombre sobre sus cifras.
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

"use client";

/**
 * Who sets the row height: the workspace shell, with what the server calculated. It goes apart from
 * the default value (`table-row-height.tsx`) so that the shell imports no value of `@mixto/core` in
 * the browser (ADR 0166, the viewer's weight).
 */
import type { ReactNode } from "react";
import { TableRowHeight } from "./table-row-height-context";

export function TableRowHeightProvider({
  height,
  children,
}: {
  height: number;
  children: ReactNode;
}) {
  return <TableRowHeight value={height}>{children}</TableRowHeight>;
}

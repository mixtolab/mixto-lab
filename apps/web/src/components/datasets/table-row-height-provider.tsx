"use client";

/**
 * Quien pone el alto de fila: el armazón del espacio, con lo que calculó el servidor. Va aparte
 * del valor por defecto (`table-row-height.tsx`) para que el armazón no importe ningún valor de
 * `@mixto/core` en el navegador (ADR 0166, el peso del visor).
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

"use client";

import { componentSizes, factoryTheme } from "@mixto/core";
import { useContext } from "react";
import { TableRowHeight } from "./table-row-height-context";

export { TableRowHeightProvider } from "./table-row-height-provider";

/** El alto de fila del tema que puso el armazón; sin él, el de fábrica. */
export function useTableRowHeight(): number {
  return useContext(TableRowHeight) ?? componentSizes.tableRowHeight[factoryTheme.density];
}

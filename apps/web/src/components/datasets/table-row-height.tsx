"use client";

import { componentSizes, factoryTheme } from "@mixto/core";
import { useContext } from "react";
import { TableRowHeight } from "./table-row-height-context";

export { TableRowHeightProvider } from "./table-row-height-provider";

/** The row height of the theme the shell set; without it, the factory one. */
export function useTableRowHeight(): number {
  return useContext(TableRowHeight) ?? componentSizes.tableRowHeight[factoryTheme.density];
}

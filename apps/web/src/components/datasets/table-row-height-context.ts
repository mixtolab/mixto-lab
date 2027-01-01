"use client";

import { createContext } from "react";

/**
 * The height of a row of data, in pixels. It is the `dataRowHeight` token with the theme density.
 * The table that draws only the visible rows needs it as a number to do its math, so it receives it
 * from the server together with the theme and does not read it again from the page. Without a
 * provider it is `null`: whoever reads it uses the factory one (`useTableRowHeight`).
 */
export const TableRowHeight = createContext<number | null>(null);

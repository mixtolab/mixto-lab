"use client";

import { createContext } from "react";

/**
 * El alto de fila de una tabla, en píxeles. Es el token `tableRowHeight` con la densidad del
 * tema. La tabla que dibuja solo las filas visibles lo necesita como número para hacer sus
 * cuentas, así que lo recibe del servidor junto con el tema y no lo vuelve a leer de la página.
 * Sin proveedor vale `null`: quien lo lee usa el de fábrica (`useTableRowHeight`).
 */
export const TableRowHeight = createContext<number | null>(null);

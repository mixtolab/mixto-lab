/**
 * El controlador de SQL Server (`tedious`), con el parche del repositorio
 * (`patches/tedious@20.6.0.patch`: `decimal` y `money` como texto exacto).
 *
 * Vive aquí y no en el conector porque el parche se declara para todo el repositorio: si solo el
 * conector lo pidiera, borrar su carpeta dejaría el parche sin usar y `pnpm install` fallaría
 * (ADR 0095 y 0253).
 */
export { Connection, Request, TYPES } from "tedious";
export { connectInSequence } from "tedious/lib/connector.js";

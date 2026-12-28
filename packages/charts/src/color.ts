/**
 * El tema admite colores en hexadecimal y en `oklch()`. La librería mezcla colores (las escalas
 * continuas) y no entiende `oklch()`, así que la capa le entrega siempre hexadecimal.
 */
export { themeColorToHex as toHex } from "@mixto/core";

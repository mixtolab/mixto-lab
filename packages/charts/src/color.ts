/**
 * The theme admits colors in hexadecimal and in `oklch()`. The library mixes colors (the continuous
 * scales) and does not understand `oklch()`, so the layer always delivers it hexadecimal.
 */
export { themeColorToHex as toHex } from "@mixto/core";

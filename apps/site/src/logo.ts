import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./root";

const drawn = readFileSync(join(ROOT, "docs/brand/logo/svg/mixtolab-logo-black.svg"), "utf8");
/** The brand file writes some numbers with the noise of adding them up: 73.92500000000001. */
const tidy = (path: string) =>
  path.replace(/\d+\.\d{4,}/g, (number) => String(Number(Number(number).toFixed(3))));

/**
 * The logo of the brand in the color of the text around it. Each path keeps its own rule to be filled:
 * with the one of the symbol, the letters have holes where their strokes cross.
 */
export const logoPaths = (drawn.match(/<path [^>]*>/g) ?? [])
  .map((path) => tidy(path.replace(/ fill="[^"]*"/, "")))
  .join("");

import { fileURLToPath } from "node:url";

/** The root of the repo: the site takes its brand, its fonts and its pictures from where they already are. */
export const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

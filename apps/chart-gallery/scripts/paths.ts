import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** The built site. It is not pushed to the repo: it is built with a command. */
export const SITE = fileURLToPath(new URL("../dist/site", import.meta.url));

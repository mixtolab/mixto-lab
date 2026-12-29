/**
 * Classes of the fields and buttons of the screens. They come from the base pieces of `@mixto/ui`
 * (ADR 0161): here only the names the screens already used remain. They do not live in `field.tsx`
 * (a client component) because what a client file exports cannot be read from the server.
 */
import { buttonClass } from "@mixto/ui";

export { inputClass } from "@mixto/ui";
export const buttonPrimary = buttonClass("primary");
export const buttonSecondary = buttonClass("secondary");
export const buttonDanger = buttonClass("danger");

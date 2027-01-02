/** Shared pieces of the shell menus. Only classes that come from the theme. */

/**
 * When the text is seen next to the icon: always (the phone's top bar), only on a wide screen
 * (expanded sidebar: on tablet it stays as an icon rail) or never (collapsed).
 */
export type LabelMode = "always" | "wide" | "never";

export function labelClass(mode: LabelMode, base = ""): string {
  if (mode === "never") return "sr-only";
  if (mode === "wide") return `hidden lg:inline ${base}`;
  return base;
}

export {
  menuContentClass as menuContent,
  menuItemClass as menuItem,
  menuLabelClass as menuLabel,
  menuSeparatorClass as menuSeparator,
} from "@mixto/ui";

/**
 * Initial of a name over the main theme color: a workspace, square; a person, round. It is as high
 * as the symbol of the app, which it goes beside on a phone.
 */
export function Initial({ text, person = false }: { text: string; person?: boolean }) {
  const letter = Array.from(text.trim())[0]?.toUpperCase() ?? "?";
  return (
    <span
      aria-hidden
      className={`inline-flex size-6 shrink-0 items-center justify-center bg-primary text-caption font-strong text-primary-foreground ${
        person ? "rounded-pill" : "rounded-theme"
      }`}
    >
      {letter}
    </span>
  );
}

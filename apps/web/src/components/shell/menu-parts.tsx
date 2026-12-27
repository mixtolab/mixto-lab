/** Piezas compartidas de los menús del armazón. Solo clases que salen del tema. */

/**
 * Cuándo se ve el texto junto al ícono: siempre (barra superior del teléfono), solo en pantalla
 * ancha (barra lateral desplegada: en tableta queda como riel de íconos) o nunca (plegada).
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

/** Inicial de un nombre sobre el color principal del tema: un espacio, cuadrado; una persona, redonda. */
export function Initial({
  text,
  small = false,
  person = false,
}: {
  text: string;
  small?: boolean;
  person?: boolean;
}) {
  const letter = Array.from(text.trim())[0]?.toUpperCase() ?? "?";
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center bg-primary font-strong text-primary-foreground ${
        person ? "rounded-pill" : "rounded-theme"
      } ${small ? "size-6 text-caption" : "size-8 text-body"}`}
    >
      {letter}
    </span>
  );
}

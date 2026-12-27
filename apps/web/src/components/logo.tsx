import { useTranslations } from "next-intl";
import { SYMBOL_PATH, WORDMARK_PATH } from "./logo-paths";

export type LogoVariant = "full" | "symbol";

/**
 * El logo de la app: el único lugar que lo dibuja (ADR 0126). Las pantallas lo piden con
 * `<Logo />` y no saben cómo es; cuando el editor de tema deje poner el logo de la instalación,
 * se cambia aquí y nada más.
 *
 * - Sin color de marca: va en el color del texto del tema (`text-foreground`), oscuro en claro y
 *   claro en oscuro (ADR 0143). Lo pone este componente; quien lo usa no le pasa color.
 * - El nombre accesible sale de la clave `app.name`; el dibujo no lleva texto propio.
 * - Su tamaño lo da el alto (`className`, por ejemplo `h-7`); el ancho sigue la proporción.
 *   `className` es solo para tamaño y lugar: `ui-rules.test.ts` dice qué clases admite.
 */
export function Logo({
  variant = "full",
  className = "",
}: {
  variant?: LogoVariant;
  className?: string;
}) {
  const t = useTranslations("app");
  const full = variant === "full";
  return (
    <svg
      role="img"
      aria-label={t("name")}
      viewBox={full ? "0 0 821 160" : "0 0 160 160"}
      fill="currentColor"
      className={`block shrink-0 text-foreground ${className}`}
    >
      <path fillRule="evenodd" d={SYMBOL_PATH} />
      {full ? <path d={WORDMARK_PATH} /> : null}
    </svg>
  );
}

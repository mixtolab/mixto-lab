import type { ReactNode } from "react";

const DOTS = {
  success: "bg-success",
  danger: "bg-danger",
  warning: "bg-warning",
  neutral: "bg-muted-foreground",
} as const;

const CHIP =
  "inline-flex items-center gap-1.5 whitespace-nowrap rounded-theme border px-2 py-0.5 text-caption font-emphasis text-foreground";

/**
 * Un estado en una lista: un punto de color y la palabra, que es la que lo dice.
 *
 * `reserve` son las palabras entre las que cambia mientras se usa la pantalla: guarda el ancho de la
 * más larga, para que al cambiar no se parta la línea ni se mueva lo que hay debajo. Van como
 * contenido de estilo, invisibles: no las lee un lector de pantalla ni las encuentra una búsqueda.
 */
export function StatusChip({
  tone,
  reserve,
  children,
}: {
  tone: keyof typeof DOTS;
  reserve?: readonly string[];
  children: ReactNode;
}) {
  const chip = (
    <span className={CHIP}>
      <span aria-hidden className={`size-1.5 rounded-pill ${DOTS[tone]}`} />
      {children}
    </span>
  );
  if (!reserve) return chip;
  return (
    <span className="inline-grid justify-items-start *:col-start-1 *:row-start-1">
      {chip}
      {reserve.map((word) => (
        <span key={word} aria-hidden className={`${CHIP} invisible`}>
          <span className="size-1.5" />
          <span data-word={word} className="before:content-[attr(data-word)]" />
        </span>
      ))}
    </span>
  );
}

"use client";

/**
 * La muestra de un color del tema. El color es el dato, no uno escrito aquí: va como relleno de un
 * dibujo y no como `style`, porque la política de contenido no deja estilos en línea sin nonce
 * (ADR 0058).
 *
 * **Es de cliente a propósito** (ADR 0147), aunque no tenga estado. Un `<svg>` escrito en un
 * componente de servidor puede mandar su contenido en partes, y React escribe la parte que llega
 * tarde dentro de un `<svg style="display:none">`, que la política bloquea. Así solo viajan el color
 * y las clases, y el dibujo se arma entero. No le pases elementos (`children`) desde el servidor.
 */
export function ColorSwatch({
  color,
  className,
  primitive = false,
}: {
  color: string;
  className: string;
  /** Una muestra de la escala cruda: su color no sale del tema del espacio. */
  primitive?: boolean;
}) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      data-primitive-swatch={primitive ? "" : undefined}
      className={`size-6 shrink-0 overflow-hidden border ${className}`}
    >
      <rect width="1" height="1" fill={color} />
    </svg>
  );
}

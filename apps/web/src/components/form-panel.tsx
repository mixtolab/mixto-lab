import type { ReactNode } from "react";

/**
 * La tarjeta de un formulario o de un ajuste: su título, una línea que lo explica y el contenido con
 * su margen. No es una región con nombre, como `Panel`: en una pantalla con varios ajustes serían
 * muchas, y su nombre se confundiría con el de los campos. `titleId` la nombra cuando hace falta.
 */
export function FormPanel({
  title,
  titleId,
  intro,
  children,
}: {
  title: string;
  titleId?: string;
  intro?: string | undefined;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={titleId}
      className="flex min-w-0 flex-col gap-4 rounded-theme-large border bg-card p-4 text-card-foreground md:p-5"
    >
      <div className="flex flex-col gap-1">
        <h2 id={titleId} className="text-subtitle font-strong">
          {title}
        </h2>
        {intro ? <p className="text-body text-muted-foreground">{intro}</p> : null}
      </div>
      {children}
    </section>
  );
}

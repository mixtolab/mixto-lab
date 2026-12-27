import type { ReactNode } from "react";

/** Una tarjeta con su cabecera: título a la izquierda y acciones a la derecha. */
export function Panel({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="flex min-w-0 flex-col overflow-hidden rounded-theme-large border bg-card text-card-foreground"
    >
      <div className="flex min-h-12 items-center justify-between gap-3 px-4 py-2">
        <h2 className="text-body font-strong">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

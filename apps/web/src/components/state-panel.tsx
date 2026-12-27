import type { ReactNode } from "react";

/**
 * Panel común de los estados de una pantalla (vacío, error, sin permiso, no encontrado).
 * Es para una pantalla entera, con su título. Lo que muestra un dato (un widget, una tabla) usa
 * el catálogo de estados: `DataState` de `@mixto/ui` (ADR 0161).
 */
export function StatePanel({
  title,
  body,
  action,
  role,
}: {
  title: string;
  body: string;
  action?: ReactNode;
  role?: "alert" | "status";
}) {
  return (
    <section
      role={role}
      className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-16 text-center"
    >
      <h1 className="text-heading font-strong">{title}</h1>
      <p className="text-muted-foreground">{body}</p>
      {action ? <div className="mt-2">{action}</div> : null}
    </section>
  );
}

export const buttonPrimary =
  "inline-flex h-control items-center justify-center rounded-theme bg-primary px-4 text-body font-emphasis text-primary-foreground hover:opacity-90 disabled:opacity-50";
export const buttonSecondary =
  "inline-flex h-control items-center justify-center rounded-theme border bg-surface px-4 text-body font-emphasis text-surface-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-50";

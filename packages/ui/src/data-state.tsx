"use client";

/**
 * El catálogo de estados (D5). Se diseñan una vez aquí y los usan todas las pantallas y los
 * widgets: ninguno dibuja el suyo. Los textos llegan traducidos.
 */
import type { ReactNode } from "react";
import { type DataStateKind, INLINE_DATA_STATES } from "./catalog";
import { cn } from "./cn";
import { Skeleton } from "./feedback";
import { Icon, type IconName, Spinner } from "./icons";

const look: Record<Exclude<DataStateKind, "loading">, { icon: IconName; mark: string }> = {
  empty: { icon: "empty", mark: "text-muted-foreground" },
  error: { icon: "danger", mark: "text-danger" },
  truncated: { icon: "cut", mark: "text-warning" },
  forbidden: { icon: "lock", mark: "text-muted-foreground" },
  stale: { icon: "clock", mark: "text-warning" },
};

export type InlineDataState = (typeof INLINE_DATA_STATES)[number];

export function isInlineDataState(kind: DataStateKind): kind is InlineDataState {
  return (INLINE_DATA_STATES as readonly string[]).includes(kind);
}

/**
 * Con `fill`, el estado ocupa el espacio que le queda a quien lo contiene y no pide el suyo: su
 * contenido no estira la celda. Si no cabe, el panel se desplaza por dentro (la silueta de carga
 * se recorta, porque no dice nada que haya que leer). Quien lo use tiene que ponerlo en una
 * columna (`flex-col`) cuyo alto no dependa de él: la celda de un widget, con el alto que le da la
 * grilla (ADR 0182). Sin `fill`, el estado pide su alto, como siempre.
 */
export function DataState({
  kind,
  title,
  body,
  action,
  fill = false,
}: {
  kind: DataStateKind;
  title: string;
  body?: string | undefined;
  action?: ReactNode;
  fill?: boolean;
}) {
  // Un aviso al lado de los datos (incompleto, atrasado) no es un panel: ocupa su línea y nada más.
  const filled = fill && !(kind !== "loading" && isInlineDataState(kind));
  // El hueco que no pide alto: sin contenido en el flujo, vale lo que sobra, y el panel va dentro.
  const slot = (panel: ReactNode) =>
    filled ? (
      <div data-mx-state-slot="" className="relative min-h-0 w-full min-w-0 flex-1 basis-0">
        {panel}
      </div>
    ) : (
      panel
    );
  if (kind === "loading") {
    return slot(
      <div
        role="status"
        aria-busy
        className={cn(
          "flex w-full min-w-0 flex-col gap-3 p-4",
          filled && "absolute inset-0 overflow-hidden",
        )}
      >
        <p className="flex items-center gap-2 text-caption text-muted-foreground">
          <Spinner />
          {title}
        </p>
        <Skeleton />
        <Skeleton shape="block" />
        {body ? <p className="text-caption text-muted-foreground">{body}</p> : null}
      </div>,
    );
  }
  const { icon, mark } = look[kind];
  const inline = isInlineDataState(kind);
  return slot(
    <div
      role={kind === "error" ? "alert" : "status"}
      data-inline={inline || undefined}
      className={cn(
        "flex w-full min-w-0",
        inline
          ? "flex-wrap items-center gap-2 rounded-theme border border-warning bg-background px-3 py-2 text-caption text-foreground"
          : filled
            ? // Centrado mientras cabe; si no cabe, empieza arriba y se desplaza (nada queda fuera de
              // alcance por arriba).
              "absolute inset-0 flex-col items-center justify-center-safe gap-1 overflow-auto px-4 py-1 text-center text-caption"
            : "flex-col items-center gap-2 px-4 py-8 text-center text-body",
      )}
    >
      {/* En una celda de pocas filas no sobra alto: el ícono va junto al título y no encima. */}
      <div className={filled ? "flex items-center gap-2 text-body" : "contents"}>
        <span className={mark}>
          <Icon name={icon} className={inline ? "size-4" : filled ? "size-6" : "size-8"} />
        </span>
        <p className="font-strong">{title}</p>
      </div>
      {body ? <p className="text-muted-foreground">{body}</p> : null}
      {action ? <div className={inline ? "" : filled ? "mt-1" : "mt-2"}>{action}</div> : null}
    </div>,
  );
}

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

/** A dónde vuelve una pantalla de detalle: la dirección y el nombre de lo que hay ahí. */
export interface BackTo {
  href: string;
  label: string;
}

/**
 * La cabecera común de una pantalla: título, una línea que la explica y sus acciones. Una pantalla
 * de detalle pone además a dónde vuelve (`back`) y, si lo tiene, su ícono (`icon`).
 *
 * Si hay ancho, las acciones van siempre al lado y es el título el que se parte en líneas: así no
 * cambian de lugar según lo que diga la línea de abajo.
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  back,
  icon,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: BackTo;
  icon?: ReactNode;
}) {
  return (
    <header className="@container flex flex-col gap-2">
      {back ? (
        <Link
          href={back.href}
          className="inline-flex max-w-full items-center gap-1.5 self-start text-caption text-muted-foreground hover:underline"
        >
          <ArrowLeft aria-hidden className="size-3.5 shrink-0" />
          {back.label}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-3 @xl:flex-nowrap">
        <div className="flex min-w-0 items-start gap-3 @xl:flex-1 @xl:shrink-0 @xl:basis-64">
          {icon}
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="break-words text-title font-strong">{title}</h1>
            {subtitle ? <p className="text-body text-muted-foreground">{subtitle}</p> : null}
          </div>
        </div>
        {actions ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 @xl:justify-end">{actions}</div>
        ) : null}
      </div>
    </header>
  );
}

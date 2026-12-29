"use client";

/**
 * La ficha de un filtro de la página (ADR 0292): un botón del alto de un campo que dice qué filtra
 * y qué hay elegido, y abre un cuadro con las opciones. Varias fichas van en una fila bajo el
 * título, como en la muestra aprobada el 26-dic-2026.
 */
import { chipClass, Icon, Popover } from "@mixto/ui";
import type { ReactNode } from "react";

export function FilterChip({
  label,
  showLabel,
  value,
  detail,
  open,
  onOpenChange,
  lead,
  menu,
  children,
}: {
  /** Qué filtra: la etiqueta de la variable, ya traducida. Siempre va en el nombre del botón. */
  readonly label: string;
  /** Si la etiqueta se ve también, antes de lo elegido. */
  readonly showLabel: boolean;
  /** Lo elegido, ya escrito para la persona. */
  readonly value: string;
  /** Lo que aclara lo elegido, en un tono apagado: las fechas de un período. */
  readonly detail?: string | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Lo que va antes del texto: un ícono. */
  readonly lead?: ReactNode;
  /** El cuadro es una lista de opciones. */
  readonly menu?: boolean;
  /** Lo que tiene el cuadro. */
  readonly children: ReactNode;
}) {
  return (
    <Popover
      label={label}
      open={open}
      onOpenChange={onOpenChange}
      {...(menu === undefined ? {} : { menu })}
      trigger={
        <button
          type="button"
          aria-label={`${label}: ${value}${detail ? `, ${detail}` : ""}`}
          className={`${chipClass(false, "default")} min-w-0 self-start`}
        >
          {lead}
          {showLabel ? (
            <span className="shrink-0 font-regular text-muted-foreground">{label}</span>
          ) : null}
          <span className="numeric min-w-0 truncate font-emphasis">{value}</span>
          {detail ? (
            <span className="numeric min-w-0 truncate font-regular text-muted-foreground">
              {detail}
            </span>
          ) : null}
          <Icon name="expand" className="size-3.5 shrink-0" />
        </button>
      }
    >
      {children}
    </Popover>
  );
}

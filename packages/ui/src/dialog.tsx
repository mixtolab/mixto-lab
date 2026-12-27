"use client";

/**
 * Diálogo y panel lateral, sobre el diálogo de Radix: encierra el foco, cierra con Escape y
 * devuelve el foco a quien lo abrió. Al abrirse traba el desplazamiento con una etiqueta `<style>`
 * que lleva el nonce del documento (ADR 0058).
 */
import * as Radix from "@radix-ui/react-dialog";
import { type ReactElement, type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import type { SheetSide } from "./catalog";
import { iconButtonClass } from "./classes";
import { cn } from "./cn";
import { Icon } from "./icons";

interface OverlayProps {
  /** El elemento que lo abre: un solo botón. Sin él, se abre con `open`. */
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description?: string | undefined;
  closeLabel: string;
  children?: ReactNode;
  /** Los botones de abajo. `DialogClose` envuelve al que solo cierra. */
  footer?: ReactNode;
  /** Qué control toma el foco al abrir, en vez del primero. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** A dónde vuelve el foco al cerrar cuando lo que abrió ya no existe (una opción de menú). */
  returnFocus?: RefObject<HTMLElement | null>;
}

export const DialogClose = Radix.Close;

function Overlay({
  trigger,
  open,
  onOpenChange,
  title,
  description,
  closeLabel,
  children,
  footer,
  initialFocus,
  returnFocus,
  panelClass,
  role,
}: OverlayProps & { panelClass: string; role?: "alertdialog" }) {
  // Sin `trigger`, Radix no sabe a quién devolver el foco y lo deja en el documento. Se anota quién
  // lo tenía al abrir: en el efecto de maquetación, antes de que lo de adentro lo pida.
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open && !trigger && document.activeElement instanceof HTMLElement) {
      opener.current = document.activeElement;
    }
  }, [open, trigger]);
  return (
    <Radix.Root
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange ? { onOpenChange } : {})}
    >
      {trigger ? <Radix.Trigger asChild>{trigger}</Radix.Trigger> : null}
      <Radix.Portal>
        <Radix.Overlay
          data-overlay=""
          className="layer-overlay fixed inset-0 backdrop-brightness-60"
        />
        <Radix.Content
          {...(role ? { role } : {})}
          // Sin descripción, Radix pide decirlo así.
          {...(description ? {} : { "aria-describedby": undefined })}
          onOpenAutoFocus={(event) => {
            if (!initialFocus?.current) return;
            event.preventDefault();
            initialFocus.current.focus();
          }}
          onCloseAutoFocus={(event) => {
            const back = returnFocus?.current ?? (trigger ? null : opener.current);
            if (!back?.isConnected) return;
            event.preventDefault();
            back.focus();
          }}
          className={cn(
            "layer-overlay fixed flex flex-col gap-4 overflow-y-auto border bg-surface p-6 text-surface-foreground shadow-floating",
            panelClass,
          )}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <Radix.Title className="text-subtitle font-strong">{title}</Radix.Title>
              {description ? (
                <Radix.Description className="text-body text-muted-foreground">
                  {description}
                </Radix.Description>
              ) : null}
            </div>
            <Radix.Close className={iconButtonClass("ghost")} aria-label={closeLabel}>
              <Icon name="close" />
            </Radix.Close>
          </div>
          {children}
          {footer ? <div className="flex flex-wrap justify-end gap-2">{footer}</div> : null}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

/** `danger` es la confirmación de algo que no se deshace: se anuncia como alerta. */
export function Dialog({
  variant = "default",
  ...props
}: OverlayProps & { variant?: "default" | "danger" }) {
  return (
    <Overlay
      {...props}
      {...(variant === "danger" ? { role: "alertdialog" as const } : {})}
      panelClass={cn(
        "top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-panel",
        variant === "danger" && "border-danger",
      )}
    />
  );
}

const sides: Record<SheetSide, string> = {
  right: "inset-y-0 right-0 w-full max-w-md",
  bottom: "inset-x-0 bottom-0 max-h-[85dvh] rounded-t-panel",
};

/** Panel lateral (`right`) u hoja desde abajo (`bottom`), la de los filtros en teléfono. */
export function Sheet({ side = "right", ...props }: OverlayProps & { side?: SheetSide }) {
  return <Overlay {...props} panelClass={sides[side]} />;
}

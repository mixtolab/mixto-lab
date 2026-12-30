"use client";

/**
 * Dialog and side panel, on top of the Radix dialog: it traps focus, closes with Escape and returns
 * focus to whoever opened it. On opening it locks scrolling with a `<style>` tag that carries the
 * document nonce (ADR 0058).
 */
import * as Radix from "@radix-ui/react-dialog";
import { type ReactElement, type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import type { SheetSide } from "./catalog";
import { iconButtonClass } from "./classes";
import { cn } from "./cn";
import { Icon } from "./icons";

interface OverlayProps {
  /** The element that opens it: a single button. Without it, it is opened with `open`. */
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description?: string | undefined;
  closeLabel: string;
  children?: ReactNode;
  /** The bottom buttons. `DialogClose` wraps the one that only closes. */
  footer?: ReactNode;
  /** Which control takes focus on opening, instead of the first one. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Where focus returns on closing when what opened it no longer exists (a menu option). */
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
  // Without `trigger`, Radix does not know whom to return focus to and leaves it on the document.
  // Who had it on opening is noted: in the layout effect, before what is inside asks for it.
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
          className="motion-veil layer-overlay fixed inset-0 backdrop-brightness-60"
        />
        <Radix.Content
          {...(role ? { role } : {})}
          // Without a description, Radix asks to say it this way.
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

/** `danger` is the confirmation of something that cannot be undone: it is announced as an alert. */
export function Dialog({
  variant = "default",
  ...props
}: OverlayProps & { variant?: "default" | "danger" }) {
  return (
    <Overlay
      {...props}
      {...(variant === "danger" ? { role: "alertdialog" as const } : {})}
      panelClass={cn(
        "motion-dialog top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-panel",
        variant === "danger" && "border-danger",
      )}
    />
  );
}

const sides: Record<SheetSide, string> = {
  right: "motion-sheet-right inset-y-0 right-0 w-full max-w-md",
  bottom: "motion-sheet-bottom inset-x-0 bottom-0 max-h-[85dvh] rounded-t-panel",
};

/** Side panel (`right`) or bottom sheet (`bottom`), that of filters on a phone. */
export function Sheet({ side = "right", ...props }: OverlayProps & { side?: SheetSide }) {
  return <Overlay {...props} panelClass={sides[side]} />;
}

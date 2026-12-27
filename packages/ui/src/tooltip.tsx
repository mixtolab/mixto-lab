"use client";

/**
 * Ayuda corta de un control. Se abre al pasar el cursor y al recibir el foco, y se cierra con
 * Escape. En pantalla táctil no hay cursor: nada que haga falta puede estar solo aquí.
 *
 * **Abre en el cuadro siguiente.** Al llegar con el Tab a un control que está fuera de la vista,
 * el navegador desplaza la página, y la librería cierra la ayuda con cualquier desplazamiento: si
 * ya estuviera abierta, quien usa teclado no la vería nunca. El navegador despacha los eventos de
 * desplazamiento antes de los cuadros de animación (HTML, "update the rendering"), así que no es
 * una espera por tiempo (ADR 0161).
 */
import * as Radix from "@radix-ui/react-tooltip";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";

export function Tooltip({ content, children }: { content: string; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  const frame = useRef<number | null>(null);
  const cancel = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);
  return (
    <Radix.Provider delayDuration={300}>
      <Radix.Root
        open={open}
        onOpenChange={(next) => {
          cancel();
          if (next) frame.current = requestAnimationFrame(() => setOpen(true));
          else setOpen(false);
        }}
      >
        {/* Mientras no abrió, la librería no avisa un cierre: la apertura pendiente se anula
            aquí si el foco se va, se aprieta una tecla de salida o se toca el control. */}
        <Radix.Trigger
          asChild
          onBlur={cancel}
          onPointerDown={cancel}
          // Con el foco puesto no: al desplazarse la página, el cursor quieto «sale» solo.
          onPointerLeave={(event) => {
            if (event.currentTarget !== event.currentTarget.ownerDocument.activeElement) cancel();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "Enter" || event.key === " ") cancel();
          }}
        >
          {children}
        </Radix.Trigger>
        <Radix.Portal>
          <Radix.Content
            data-tooltip-content=""
            sideOffset={4}
            collisionPadding={8}
            className="layer-popover max-w-64 rounded-theme border bg-menu px-2 py-1 text-caption text-menu-foreground shadow-floating"
          >
            {content}
          </Radix.Content>
        </Radix.Portal>
      </Radix.Root>
    </Radix.Provider>
  );
}

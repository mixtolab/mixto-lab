"use client";

/**
 * Short help of a control. It opens on hovering and on receiving focus, and closes with Escape. On
 * a touch screen there is no cursor: nothing that is needed can be only here.
 *
 * **It opens on the next frame.** On reaching with Tab a control that is out of view, the browser
 * scrolls the page, and the library closes the help with any scroll: if it were already open,
 * whoever uses the keyboard would never see it. The browser dispatches scroll events before
 * animation frames (HTML, "update the rendering"), so it is not a wait by time (ADR 0161).
 */
import * as Radix from "@radix-ui/react-tooltip";
import { type ReactElement, type ReactNode, useCallback, useEffect, useRef, useState } from "react";

export function Tooltip({ content, children }: { content: ReactNode; children: ReactElement }) {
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
        {/* While it has not opened, the library does not report a close: the pending opening is
            cancelled here if focus leaves, an exit key is pressed or the control is touched. */}
        <Radix.Trigger
          asChild
          onBlur={cancel}
          onPointerDown={cancel}
          // With focus on it, no: when the page scrolls, the still cursor «leaves» by itself.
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
            className="motion-tip layer-popover max-w-64 rounded-theme border bg-menu px-2 py-1 text-caption text-menu-foreground shadow-floating"
          >
            {content}
          </Radix.Content>
        </Radix.Portal>
      </Radix.Root>
    </Radix.Provider>
  );
}

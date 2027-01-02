"use client";

import { useEffect, useRef } from "react";
import type { PageDataState } from "@/lib/viewer/data-state";
import { dataArrived } from "@/lib/viewer/in-sight";
import type { ViewWidget } from "@/lib/viewer/model";
import { type PageOpenNote, pageOpenNote } from "@/lib/viewer/page-open";

/**
 * Notes that the page was opened (ADR 0401). Without `url`, as in the editor, it notes nothing. It waits
 * for what is in sight, once all of it is `drawn` (ADR 0459).
 */
export function usePageOpen(
  url: string | undefined,
  inSight: readonly ViewWidget[],
  drawn: boolean,
  data: PageDataState,
): void {
  const note = useRef<PageOpenNote | null>(null);
  useEffect(() => {
    if (url === undefined) return;
    const open = pageOpenNote({
      visible: document.visibilityState === "visible",
      now: () => performance.now(),
      send: (readyMs) => {
        // It goes even if the page closes now. A note that is lost changes nothing for whoever looks.
        void fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ readyMs }),
          keepalive: true,
        }).catch(() => undefined);
      },
    });
    note.current = open;
    const turned = () => open.visible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", turned);
    return () => {
      document.removeEventListener("visibilitychange", turned);
      open.leave();
      note.current = null;
    };
  }, [url]);

  const waited = inSight.some((widget) => widget.hasData);
  const arrived = drawn && dataArrived(inSight, data);
  // After the effect that makes the note: React runs them in this order.
  useEffect(() => {
    if (arrived) note.current?.ready(waited);
  }, [arrived, waited]);
}

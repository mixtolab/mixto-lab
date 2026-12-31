import { createContext, type ReactNode } from "react";
import type { PageDataState } from "@/lib/viewer/data-state";

/** Only the editor provides notes. A published viewer never needs the editable document. */
export const PreviewNotes = createContext<
  ((data: PageDataState, timeZone?: string) => ReactNode) | null
>(null);

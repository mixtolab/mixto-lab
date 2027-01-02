/**
 * The line of a cell's title, for what a widget needs to say on it (ADR 0311): what the list is
 * about, before the title, or a small control or a date at its end. The viewer draws the line and
 * lends its two ends; a widget drawn without a cell says the same above its content.
 */
import { createContext, type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";

export interface CellHead {
  readonly lead: HTMLElement | null;
  readonly aside: HTMLElement | null;
}

const Head = createContext<CellHead | null>(null);
export const CellHeadProvider = Head.Provider;

/** Whether the cell has a line of title over what the widget draws. */
export const useTitled = (): boolean => useContext(Head) !== null;

function Placed({ end, children }: { end: keyof CellHead; children: ReactNode }) {
  const head = useContext(Head);
  if (head === null) return <div className="flex min-w-0 items-center gap-2">{children}</div>;
  // The line is there from the first drawing; its ends, one step later.
  return head[end] === null ? null : createPortal(children, head[end]);
}

export const CellLead = ({ children }: { children: ReactNode }) => (
  <Placed end="lead">{children}</Placed>
);
export const CellAside = ({ children }: { children: ReactNode }) => (
  <Placed end="aside">{children}</Placed>
);

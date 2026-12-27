import type { ReactNode } from "react";

const DOTS = {
  success: "bg-success",
  danger: "bg-danger",
  warning: "bg-warning",
  neutral: "bg-muted-foreground",
} as const;

/** Un estado en una lista: un punto de color y la palabra, que es la que lo dice. */
export function StatusChip({ tone, children }: { tone: keyof typeof DOTS; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-theme border px-2 py-0.5 text-caption font-emphasis text-foreground">
      <span aria-hidden className={`size-1.5 rounded-pill ${DOTS[tone]}`} />
      {children}
    </span>
  );
}

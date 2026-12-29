import type { ReactNode } from "react";

/**
 * A card with its header: title on the left and actions on the right. If they do not fit together in
 * the card width, the actions go down under the title (ADR 0240: the card width rules).
 */
export function Panel({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      data-enter="panel"
      aria-label={title}
      className="flex min-w-0 flex-col overflow-hidden rounded-theme-large border bg-card text-card-foreground"
    >
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2">
        <h2 className="text-body font-strong">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

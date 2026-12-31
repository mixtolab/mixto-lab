import type { ReactNode } from "react";

// The buttons are those of `@mixto/ui`: here only the name the screens ask for them by remains.
export { buttonDanger, buttonPrimary, buttonSecondary } from "./forms/classes";

/**
 * Common panel of the states of a screen (empty, error, no permission, not found). It is for a
 * whole screen, with its title. What shows a piece of data (a widget, a table) uses the state
 * catalog: `DataState` of `@mixto/ui` (ADR 0161).
 */
export function StatePanel({
  title,
  body,
  action,
  role,
  align = "center",
}: {
  title: string;
  body: string;
  action?: ReactNode;
  role?: "alert" | "status";
  /** `start`: where the forms go, in the frame of the public screens (ADR 0355). */
  align?: "center" | "start";
}) {
  return (
    <section
      role={role}
      className={
        align === "start"
          ? "flex flex-col items-start gap-3"
          : "mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-16 text-center"
      }
    >
      <h1 className="text-heading font-strong">{title}</h1>
      <p className="text-muted-foreground">{body}</p>
      {action ? <div className="mt-2">{action}</div> : null}
    </section>
  );
}

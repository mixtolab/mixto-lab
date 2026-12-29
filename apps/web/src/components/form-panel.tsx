import type { ReactNode } from "react";

/**
 * The card of a form or of a setting: its title, a line that explains it and the content with its
 * margin. It is not a named region, like `Panel`: on a screen with several settings there would be
 * many, and their name would be confused with that of the fields. `titleId` names it when needed.
 */
export function FormPanel({
  title,
  titleId,
  intro,
  children,
}: {
  title: string;
  titleId?: string;
  intro?: string | undefined;
  children: ReactNode;
}) {
  return (
    <section
      data-enter="panel"
      aria-labelledby={titleId}
      className="flex min-w-0 flex-col gap-4 rounded-theme-large border bg-card p-4 text-card-foreground md:p-5"
    >
      <div className="flex flex-col gap-1">
        <h2 id={titleId} className="text-subtitle font-strong">
          {title}
        </h2>
        {intro ? <p className="text-body text-muted-foreground">{intro}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** How many columns reach what they are measured against (ADR 0336), said large over them. */
import { FIGURE_OF_PIECE, Figure } from "@mixto/widgets-kit/figure";
import { calledBeside } from "@mixto/widgets-kit/headline";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

export function Met({
  title,
  name,
  when,
  met: { met, count },
  said,
  children,
}: {
  /** What is read right before it: it is not said twice. */
  title: string | null;
  name: string;
  when: string;
  met: { readonly met: number; readonly count: number };
  /** What those bars do: they reach the goal, or stay within the limit. */
  said: string;
  children: ReactNode;
}) {
  const t = useTranslations("widgets.barChart");
  const f = useTranslations("widgets.figures");
  const called = calledBeside(title, name, when, f);
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
      {called === "" ? null : (
        <p className="m-0 min-w-0 truncate text-body text-muted-foreground">{called}</p>
      )}
      <Figure text={String(met)} size={FIGURE_OF_PIECE} />
      <span className="text-body text-muted-foreground">{t("metOf", { count })}</span>
      <span className="text-body font-emphasis">{said}</span>
      {children}
    </div>
  );
}

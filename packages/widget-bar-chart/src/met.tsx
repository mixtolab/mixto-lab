/** How many columns reach what they are measured against (ADR 0336), said large over them. */
import { FIGURE_OF_PIECE, Figure } from "@mixto/widgets-kit/figure";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

export function Met({
  name,
  when,
  met: { met, count },
  said,
  children,
}: {
  name: string;
  when: string;
  met: { readonly met: number; readonly count: number };
  /** What those bars do: they reach the goal, or stay within the limit. */
  said: string;
  children: ReactNode;
}) {
  const t = useTranslations("widgets.barChart");
  const f = useTranslations("widgets.figures");
  return (
    <div className="flex min-w-0 flex-col">
      <p className="m-0 min-w-0 truncate text-caption text-muted-foreground">
        {when === "" ? name : f("headline", { name, when })}
      </p>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <Figure text={String(met)} size={FIGURE_OF_PIECE} />
        <span className="text-body text-muted-foreground">{t("metOf", { count })}</span>
        <span className="text-body font-emphasis">{said}</span>
        {children}
      </div>
    </div>
  );
}

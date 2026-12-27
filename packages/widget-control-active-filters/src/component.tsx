import { buttonClass, iconButtonClass } from "@mixto/ui";
import type { WidgetVariable, WidgetViewProps } from "@mixto/widgets";
import { valueText } from "@mixto/widgets-kit/control-text";
import { writers } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { CLEAR_EVENT, readOptions } from "./options";

/**
 * Las etiquetas de filtros activos: como los filtros de Tinta, el nombre apagado y el valor en
 * peso de énfasis, cada una con su botón para quitarla, y «Restablecer» al final. El valor se
 * escribe con la función de formato, en el idioma del espacio.
 */
export default function ControlActiveFilters({
  format,
  options,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.controls");
  const chosen = readOptions(options);
  const write = useMemo(() => writers(format), [format]);
  const names = interactions?.events[CLEAR_EVENT]?.clears ?? [];
  const watched = names
    .map((name) => interactions?.variables[name])
    .filter((v): v is WidgetVariable => v !== undefined);
  if (watched.length === 0) {
    return <p className="m-0 text-caption text-muted-foreground">{t("unbound")}</p>;
  }
  const active = watched.filter((v) => !v.isDefault);
  if (active.length === 0) {
    return chosen.showEmpty ? (
      <p className="m-0 text-caption text-muted-foreground">{t("active.empty")}</p>
    ) : null;
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <ul aria-label={t("active.label")} className="m-0 flex min-w-0 list-none flex-wrap gap-2 p-0">
        {active.map((v) => (
          <li
            key={v.name}
            className="inline-flex min-h-control min-w-0 items-center gap-1 rounded-pill border-(length:--mx-border-thin) bg-surface pl-3 text-body text-surface-foreground max-md:min-h-touch"
          >
            <span className="text-muted-foreground">{v.label}</span>
            <span className="min-w-0 break-words font-emphasis">
              {valueText(v, t, write.of, write.list)}
            </span>
            <button
              type="button"
              aria-label={t("active.remove", { name: v.label })}
              onClick={() => interactions?.emit(CLEAR_EVENT, { only: [v.name] })}
              className={`${iconButtonClass("ghost")} rounded-pill max-md:w-touch`}
            >
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                strokeLinecap="round"
                className="size-4 fill-none stroke-current stroke-(length:--mx-stroke-icon)"
              >
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </li>
        ))}
      </ul>
      {chosen.showReset ? (
        <button
          type="button"
          aria-label={t("active.resetLabel")}
          onClick={() => interactions?.emit(CLEAR_EVENT)}
          className={buttonClass("ghost")}
        >
          {t("active.reset")}
        </button>
      ) : null}
    </div>
  );
}

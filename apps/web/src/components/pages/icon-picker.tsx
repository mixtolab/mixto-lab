"use client";

import { PAGE_ICONS, type PageIcon } from "@mixto/core";
import { useTranslations } from "next-intl";
import { COMMON_PAGE_ICON, PAGE_ICON_SHAPES } from "@/components/page-icons";

/** The icon a page is recognized by in the menu and the lists (ADR 0306). */
export function IconPicker({
  value,
  onChange,
}: {
  value: PageIcon | null;
  onChange: (value: PageIcon | null) => void;
}) {
  const t = useTranslations("pages.icons");
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="pb-1.5 text-body font-emphasis">{t("label")}</legend>
      <div className="flex flex-wrap gap-1">
        {([null, ...PAGE_ICONS] as const).map((icon) => {
          const Shape = icon === null ? COMMON_PAGE_ICON : PAGE_ICON_SHAPES[icon];
          const name = t(icon === null ? "common" : `names.${icon}`);
          return (
            <button
              key={icon ?? ""}
              type="button"
              title={name}
              aria-label={name}
              aria-pressed={value === icon}
              onClick={() => onChange(icon)}
              className={`inline-flex size-touch items-center justify-center rounded-theme border transition md:size-8 ${
                value === icon
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              }`}
            >
              <Shape aria-hidden className="size-4" />
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

"use client";

import { useTranslations } from "next-intl";
import { type ComponentProps, useState } from "react";
import { inputClass } from "./classes";

/**
 * A password field that lets whoever types it look at it. That is why it is asked for once: what is
 * seen does not need to be typed again to find a mistake (ADR 0382).
 */
export function PasswordInput(props: Omit<ComponentProps<"input">, "type" | "className">) {
  const t = useTranslations("forms.password");
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input
        {...props}
        type={shown ? "text" : "password"}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className={`${inputClass} w-full pr-20`}
      />
      <button
        type="button"
        aria-controls={props.id}
        onClick={() => setShown(!shown)}
        className="absolute inset-y-0 right-0 rounded-theme px-3 text-support text-muted-foreground hover:text-foreground"
      >
        {shown ? t("hide") : t("show")}
        {/* So that it is known what it shows without seeing where it is. */}
        <span className="sr-only"> {t("typed")}</span>
      </button>
    </div>
  );
}

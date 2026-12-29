import { useTranslations } from "next-intl";
import { SYMBOL_PATH, WORDMARK_PATH } from "./logo-paths";

export type LogoVariant = "full" | "symbol";

/**
 * The app logo: the only place that draws it (ADR 0126). Screens ask for it with `<Logo />` and do
 * not know what it is like; when the theme editor lets the installation logo be set, it is changed
 * here and nowhere else.
 *
 * - Without brand color: it goes in the theme text color (`text-foreground`), dark in light and
 *   light in dark (ADR 0143). This component sets it; whoever uses it passes it no color.
 * - The accessible name comes from the `app.name` key; the drawing carries no text of its own.
 * - Its size is given by the height (`className`, for example `h-7`); the width follows the
 *   proportion. `className` is only for size and place: `ui-rules.test.ts` says which classes it
 *   admits.
 */
export function Logo({
  variant = "full",
  className = "",
}: {
  variant?: LogoVariant;
  className?: string;
}) {
  const t = useTranslations("app");
  const full = variant === "full";
  return (
    <svg
      role="img"
      aria-label={t("name")}
      viewBox={full ? "0 0 821 160" : "0 0 160 160"}
      fill="currentColor"
      className={`block shrink-0 text-foreground ${className}`}
    >
      <path fillRule="evenodd" d={SYMBOL_PATH} />
      {full ? <path d={WORDMARK_PATH} /> : null}
    </svg>
  );
}

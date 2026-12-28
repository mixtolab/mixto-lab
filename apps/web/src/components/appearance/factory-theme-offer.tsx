"use client";

/**
 * El aviso de que hay un tema de fábrica nuevo y el tema del espacio sigue sobre el anterior
 * (ADR 0276). Antes de aceptar muestra qué textos quedarían sin leerse bien y qué valores cambian.
 */
import { MIN_TEXT_CONTRAST } from "@mixto/core";
import { Button, Notice } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { ColorSwatch } from "@/components/color-swatch";
import { FormError } from "@/components/forms/field";
import type { ThemeComparison } from "@/lib/theme-comparison";
import { useAppFormat } from "@/lib/use-format";
import type { FieldErrors } from "@/lib/workspace-settings";

export interface OfferState {
  errors: FieldErrors;
  saved?: boolean;
}

export interface OfferView {
  version: string;
  target: number;
  comparison: ThemeComparison;
}

/** Hacia abajo: 4,498 no llega al mínimo de 4,5 y no puede escribirse como si llegara. */
const truncated = (ratio: number) => Math.floor(ratio * 100) / 100;

export function FactoryThemeOffer({
  offer,
  action,
}: {
  /** `null` si no hay nada que aceptar. Se monta igual, para decir que quedó aceptado. */
  offer: OfferView | null;
  action: (state: OfferState, form: FormData) => Promise<OfferState>;
}) {
  const t = useTranslations("settings.appearance.factoryOffer");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  if (!offer) {
    if (!state.saved) return null;
    return <Notice tone="success" toneLabel={t("tones.success")} title={t("accepted")} />;
  }
  const { comparison } = offer;
  const worse = comparison.unreadableNext.length > 0;
  return (
    <section
      aria-labelledby="factory-offer"
      className="flex max-w-3xl flex-col gap-4 rounded-theme-large border bg-card p-4 text-body text-card-foreground"
    >
      <div className="flex flex-col gap-1">
        <h2 id="factory-offer" className="text-subtitle font-strong">
          {t("title")}
        </h2>
        <p className="text-muted-foreground">{t("body")}</p>
      </div>
      <Notice
        tone={worse ? "warning" : "success"}
        toneLabel={t(worse ? "tones.warning" : "tones.success")}
        title={t(worse ? "contrast.fails" : "contrast.passes", {
          count: comparison.unreadableNext.length,
          total: comparison.pairs,
        })}
      >
        {t("contrast.now", { count: comparison.unreadableNow })}
      </Notice>
      {worse ? <Unreadable comparison={comparison} /> : null}
      <Changes comparison={comparison} />
      <form action={formAction} className="flex flex-col items-start gap-3">
        <input type="hidden" name="version" value={offer.version} />
        <input type="hidden" name="target" value={offer.target} />
        <FormError error={state.errors.form} />
        <Button type="submit" loading={pending}>
          {t("accept")}
        </Button>
      </form>
    </section>
  );
}

/** Los textos que no llegarían al mínimo, con su contraste de hoy y el que tendrían. */
function Unreadable({ comparison }: { comparison: ThemeComparison }) {
  const t = useTranslations("settings.appearance");
  const format = useAppFormat();
  const ratio = (value: number | null) =>
    value === null ? t("factoryOffer.contrast.unknown") : format.number(truncated(value), 2);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground">
        {t("factoryOffer.contrast.minimum", { min: format.number(MIN_TEXT_CONTRAST, 1) })}
      </p>
      <ul className="flex flex-col divide-y">
        {comparison.unreadableNext.map((pair) => (
          <li
            key={`${pair.mode}.${pair.text}.${pair.background}`}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
          >
            <span className="flex">
              <ColorSwatch color={pair.colors.text} className="rounded-theme" />
              <ColorSwatch color={pair.colors.background} className="rounded-theme" />
            </span>
            <span className="min-w-0 flex-1">
              {t("factoryOffer.contrast.pair", {
                mode: t(pair.mode),
                text: t(`tokens.${pair.text}`),
                background: t(`tokens.${pair.background}`),
              })}
            </span>
            <span className="text-muted-foreground">
              {t("factoryOffer.change", { now: ratio(pair.now), next: ratio(pair.next) })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Los colores y los ajustes que cambiarían. */
function Changes({ comparison }: { comparison: ThemeComparison }) {
  const t = useTranslations("settings.appearance");
  const format = useAppFormat();
  const setting = ({ key }: ThemeComparison["settings"][number], value: string | number) => {
    if (typeof value === "number") {
      return t("factoryOffer.pixels", { value: format.number(value) });
    }
    if (key !== "density") return value;
    return t(value === "compact" ? "factoryOffer.compact" : "factoryOffer.comfortable");
  };
  return (
    <details>
      <summary className="cursor-pointer font-emphasis">
        {t("factoryOffer.changes", {
          count: comparison.colors.length + comparison.settings.length,
        })}
      </summary>
      <ul className="mt-2 flex flex-col divide-y">
        {comparison.settings.map((change) => (
          <li key={change.key} className="flex flex-wrap justify-between gap-x-3 gap-y-1 py-2">
            <span>{t(`factoryOffer.settings.${change.key}`)}</span>
            <span className="min-w-0 break-words text-muted-foreground">
              {t("factoryOffer.change", {
                now: setting(change, change.now),
                next: setting(change, change.next),
              })}
            </span>
          </li>
        ))}
        {comparison.colors.map((change) => (
          <li
            key={`${change.mode}.${change.token}`}
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2"
          >
            <span className="min-w-0">
              {t("factoryOffer.color", { mode: t(change.mode), name: t(`tokens.${change.token}`) })}
            </span>
            <span className="flex items-center gap-2 text-muted-foreground">
              <ColorSwatch color={change.now} className="rounded-theme" />
              <ColorSwatch color={change.next} className="rounded-theme" />
              {t("factoryOffer.change", { now: change.now, next: change.next })}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

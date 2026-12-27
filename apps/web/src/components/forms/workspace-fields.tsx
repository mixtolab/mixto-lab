"use client";

import { deviceTimeZone, isZoneName } from "@mixto/core";
import { formatLocales, isFormatLocale, tolerantFormatter } from "@mixto/core/format";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { LOCALES } from "@/i18n/locales";
import { engineLocale } from "@/lib/engine-locale";
import { useCurrencyOptions } from "@/lib/use-currency-options";
import { useAppFormat } from "@/lib/use-format";
import { type FieldErrors, slugify } from "@/lib/workspace-settings";
import { describedBy, Field, inputClass } from "./field";

export interface WorkspaceFieldValues {
  name: string;
  slug: string;
  timezone: string;
  locale: string;
  formatLocale: string;
  currency: string;
  weekStart: number | null;
}

/** Primer día de la semana según el idioma del navegador (1 lunes ... 7 domingo), si lo sabe. */
function browserWeekStart(): number | null {
  try {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    return locale.getWeekInfo?.().firstDay ?? locale.weekInfo?.firstDay ?? null;
  } catch {
    return null;
  }
}

/** El formato regional del navegador, solo si dice de qué país es: no se le inventa uno. */
function browserFormatLocale(): string | null {
  try {
    const { language, region } = new Intl.Locale(navigator.language);
    const tag = `${language}-${region}`;
    return region !== undefined && isFormatLocale(tag) ? tag : null;
  } catch {
    return null;
  }
}

/** Con qué se arma el ejemplo del formato elegido: un monto y un día cualesquiera. */
const SAMPLE_AMOUNT = 1234567.89;
const SAMPLE_DAY = "2026-12-31";

/**
 * Campos de los ajustes de un espacio. Lo que viene vacío se completa con lo del navegador
 * (zona horaria, inicio de semana) y con el idioma de la pantalla; la moneda se elige siempre. El
 * formato regional del navegador solo se propone en el primer arranque: en los ajustes, lo que nadie
 * eligió queda sin elegir.
 * Mientras no se toque la dirección, se arma sola a partir del nombre.
 */
export function WorkspaceFields({
  initial,
  errors,
  slugEditable = true,
  suggestFormatLocale = false,
}: {
  initial: WorkspaceFieldValues;
  errors: FieldErrors;
  slugEditable?: boolean;
  suggestFormatLocale?: boolean;
}) {
  const t = useTranslations("forms.workspace");
  const uiLocale = useLocale();
  const format = useAppFormat();
  const [name, setName] = useState(initial.name);
  const [slug, setSlug] = useState(initial.slug);
  const [slugTouched, setSlugTouched] = useState(initial.slug !== "");
  const [timezone, setTimezone] = useState(initial.timezone);
  const [weekStart, setWeekStart] = useState(initial.weekStart);
  const [formatLocale, setFormatLocale] = useState(initial.formatLocale);
  const [currency, setCurrency] = useState(initial.currency);
  // Las listas de zonas y monedas dependen de los datos de idioma de cada motor: el servidor y
  // el navegador pueden tener listas distintas. Se arman en el navegador, después de montar.
  const [mounted, setMounted] = useState(false);

  // Valores del navegador: solo existen en el cliente, por eso van después de la primera pintura.
  useEffect(() => {
    setMounted(true);
    // Un equipo que dice su zona como desfase no propone nada: se elige de la lista.
    if (!timezone && isZoneName(deviceTimeZone())) setTimezone(deviceTimeZone());
    if (weekStart === null) setWeekStart(browserWeekStart() ?? 1);
  }, [timezone, weekStart]);
  // Una sola vez: quien después elige "como el idioma" no recibe otra propuesta.
  useEffect(() => {
    if (suggestFormatLocale) setFormatLocale((chosen) => chosen || (browserFormatLocale() ?? ""));
  }, [suggestFormatLocale]);

  // Un desfase que ya estaba guardado se avisa antes de intentar guardar otra cosa.
  const timezoneError =
    errors.timezone ?? (timezone && !isZoneName(timezone) ? "timezone" : undefined);

  const timezones = useMemo(() => {
    const list = mounted ? Intl.supportedValuesOf("timeZone") : [];
    return timezone && !list.includes(timezone) ? [timezone, ...list] : list;
  }, [timezone, mounted]);

  const currencies = useCurrencyOptions(initial.currency || null);

  // Armar la lista cuesta: se hace una vez, y aparte se le suma lo que no traiga.
  const listedRegions = useMemo(() => {
    const regionNames = new Intl.DisplayNames([uiLocale], { type: "region" });
    const languageNames = new Intl.DisplayNames([uiLocale], { type: "language" });
    const collator = new Intl.Collator(uiLocale);
    return (mounted ? formatLocales(LOCALES) : [])
      .map(({ tag, language, region }) => ({
        tag,
        label: `${regionNames.of(region) ?? region} · ${languageNames.of(language) ?? language}`,
      }))
      .sort((a, b) => collator.compare(a.label, b.label));
  }, [uiLocale, mounted]);

  const regions = useMemo(() => {
    const languageNames = new Intl.DisplayNames([uiLocale], { type: "language" });
    // Lo guardado y lo elegido se ofrecen aunque la lista no los traiga: un formato de otro
    // idioma que propone el navegador (`fr-CA`), o solo un idioma.
    const extra = [...new Set([initial.formatLocale, formatLocale])]
      .filter((tag) => tag !== "" && !listedRegions.some((r) => r.tag === tag))
      .map((tag) => ({ tag, label: languageNames.of(tag) ?? tag }));
    return [...extra, ...listedRegions];
  }, [uiLocale, listedRegions, initial.formatLocale, formatLocale]);

  const example = useMemo(() => {
    if (!mounted) return null;
    const language = initial.locale || uiLocale;
    const formatter = tolerantFormatter({
      locale: engineLocale(formatLocale || language, language),
      timeZone: timezone || undefined,
      currency: currency || undefined,
    });
    const amount = formatter.of({
      kind: currency ? "currency" : "number",
      decimals: null,
      compact: false,
    })(SAMPLE_AMOUNT);
    const day = formatter.of({ kind: "date", dateStyle: "short" })(SAMPLE_DAY);
    return amount.ok && day.ok ? `${amount.text} · ${day.text}` : null;
  }, [mounted, formatLocale, timezone, currency, initial.locale, uiLocale]);
  const formatHint = example ? t("formatLocaleExample", { example }) : undefined;

  const weekdays = useMemo(() => {
    // 2024-01-01 fue lunes: el día d (1 a 7) es el 2024-01-0d.
    return [1, 2, 3, 4, 5, 6, 7].map((d) => ({
      value: d,
      label: format.date(`2024-01-0${d}`, "weekday"),
    }));
  }, [format]);

  const languages = useMemo(() => {
    const names = new Intl.DisplayNames([uiLocale], { type: "language" });
    return LOCALES.map((l) => ({ value: l, label: names.of(l) ?? l }));
  }, [uiLocale]);

  return (
    <div className="flex flex-col gap-4">
      <Field id="ws-name" label={t("name")} error={errors.name}>
        <input
          id="ws-name"
          name="name"
          required
          maxLength={80}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (!slugTouched && slugEditable) setSlug(slugify(e.target.value));
          }}
          className={inputClass}
          {...describedBy("ws-name", errors.name)}
        />
      </Field>
      <Field id="ws-slug" label={t("slug")} hint={t("slugHint")} error={errors.slug}>
        <input
          id="ws-slug"
          name="slug"
          required
          maxLength={64}
          value={slug}
          readOnly={!slugEditable}
          onChange={(e) => {
            setSlugTouched(true);
            setSlug(e.target.value.toLowerCase());
          }}
          className={`${inputClass} font-mono`}
          autoCapitalize="off"
          spellCheck={false}
          {...describedBy("ws-slug", errors.slug, t("slugHint"))}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="ws-timezone" label={t("timezone")} error={timezoneError}>
          <select
            id="ws-timezone"
            name="timezone"
            required
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            className={inputClass}
            {...describedBy("ws-timezone", timezoneError)}
          >
            {timezone ? null : <option value="">{t("choose")}</option>}
            {timezones.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </select>
        </Field>
        <Field id="ws-locale" label={t("locale")} error={errors.locale}>
          <select
            id="ws-locale"
            name="locale"
            required
            defaultValue={initial.locale || uiLocale}
            className={inputClass}
            {...describedBy("ws-locale", errors.locale)}
          >
            {languages.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </Field>
        <Field
          id="ws-format-locale"
          label={t("formatLocale")}
          hint={formatHint}
          error={errors.formatLocale}
        >
          <select
            id="ws-format-locale"
            name="formatLocale"
            value={formatLocale}
            onChange={(e) => setFormatLocale(e.target.value)}
            className={inputClass}
            {...describedBy("ws-format-locale", errors.formatLocale, formatHint)}
          >
            <option value="">{t("formatLocaleByLanguage")}</option>
            {regions.map((r) => (
              <option key={r.tag} value={r.tag}>
                {r.label}
              </option>
            ))}
          </select>
        </Field>
        <Field id="ws-currency" label={t("currency")} error={errors.currency}>
          <select
            id="ws-currency"
            name="currency"
            required
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
            className={inputClass}
            {...describedBy("ws-currency", errors.currency)}
          >
            <option value="" disabled>
              {t("choose")}
            </option>
            {currencies.map((c) => (
              <option key={c.code} value={c.code}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>
        <Field id="ws-week" label={t("weekStart")} error={errors.weekStart}>
          <select
            id="ws-week"
            name="weekStart"
            required
            value={weekStart ?? ""}
            onChange={(e) => setWeekStart(Number(e.target.value))}
            className={inputClass}
            {...describedBy("ws-week", errors.weekStart)}
          >
            {weekStart === null ? <option value="">{t("choose")}</option> : null}
            {weekdays.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </div>
  );
}

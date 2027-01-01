"use client";

import { deviceTimeZone, isZoneName } from "@mixto/core";
import { formatLocales, tolerantFormatter } from "@mixto/core/format";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { LOCALES } from "@/i18n/locales";
import { regionalFormat } from "@/lib/browser-region";
import { engineLocale } from "@/lib/engine-locale";
import { useCurrencyOptions } from "@/lib/use-currency-options";
import { useAppFormat } from "@/lib/use-format";
import { type FieldErrors, slugify } from "@/lib/workspace-settings";
import { describedBy, Field, inputClass } from "./field";
import { KeptSelect } from "./kept-select";
import { useTypedBefore } from "./typed-before";

export interface WorkspaceFieldValues {
  name: string;
  slug: string;
  timezone: string;
  locale: string;
  formatLocale: string;
  currency: string;
  weekStart: number | null;
}

/**
 * First day of the week according to the browser language (1 Monday ... 7 Sunday), if it knows it.
 */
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

/** What the example of the chosen format is built with: any amount and any day. */
const SAMPLE_AMOUNT = 1234567.89;
const SAMPLE_DAY = "2026-12-31";

/**
 * Fields of the settings of a workspace. What comes empty is completed with what the browser has
 * (time zone, week start) and with the screen language; the currency is always chosen. The browser's
 * regional format is only proposed on first run: in the settings, what nobody chose stays unchosen.
 * While the address is not touched, it is built on its own from the name.
 */
export function WorkspaceFields({
  initial,
  errors,
  slugEditable = true,
  suggestFormatLocale = false,
  brief = false,
}: {
  initial: WorkspaceFieldValues;
  errors: FieldErrors;
  slugEditable?: boolean;
  suggestFormatLocale?: boolean;
  /**
   * On first run: the name and the currency are asked for, and the rest, which the browser knows, is
   * only shown written out, to be changed if it is wrong.
   */
  brief?: boolean;
}) {
  const t = useTranslations("forms.workspace");
  const uiLocale = useLocale();
  const format = useAppFormat();
  const [name, setName] = useState(initial.name);
  const [slug, setSlug] = useState(initial.slug);
  const [slugTouched, setSlugTouched] = useState(initial.slug !== "");
  const [timezone, setTimezone] = useState(initial.timezone);
  const [weekStart, setWeekStart] = useState(initial.weekStart);
  const [locale, setLocale] = useState(initial.locale || uiLocale);
  const [formatLocale, setFormatLocale] = useState(initial.formatLocale);
  const [currency, setCurrency] = useState(initial.currency);
  // The lists of zones and currencies depend on the language data of each engine: the server and
  // the browser may have different lists. They are built in the browser, after mounting.
  const [mounted, setMounted] = useState(false);

  // Browser values: they only exist on the client, so they go after the first paint.
  useEffect(() => {
    setMounted(true);
    // A machine that says its zone as an offset proposes nothing: it is chosen from the list.
    if (!timezone && isZoneName(deviceTimeZone())) setTimezone(deviceTimeZone());
    if (weekStart === null) setWeekStart(browserWeekStart() ?? 1);
  }, [timezone, weekStart]);
  // Only once: whoever later chooses "as the language" does not receive another proposal.
  useEffect(() => {
    if (suggestFormatLocale)
      setFormatLocale(
        (chosen) => chosen || (regionalFormat(navigator.language, deviceTimeZone()) ?? ""),
      );
  }, [suggestFormatLocale]);

  // An offset that was already saved is warned about before trying to save anything else.
  const timezoneError =
    errors.timezone ?? (timezone && !isZoneName(timezone) ? "timezone" : undefined);

  const timezones = useMemo(() => {
    const list = mounted ? Intl.supportedValuesOf("timeZone") : [];
    return timezone && !list.includes(timezone) ? [timezone, ...list] : list;
  }, [timezone, mounted]);

  const currencies = useCurrencyOptions(initial.currency || null);

  // Building the list is costly: it is done once, and what it does not bring is added apart.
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
    // What is saved and what is chosen are offered even if the list does not bring them: a format
    // of another language the browser proposes (`fr-CA`), or just a language.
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
    // 2024-01-01 was a Monday: day d (1 to 7) is 2024-01-0d.
    return [1, 2, 3, 4, 5, 6, 7].map((d) => ({
      value: d,
      label: format.date(`2024-01-0${d}`, "weekday"),
    }));
  }, [format]);

  const weekday = weekdays.find((d) => d.value === weekStart)?.label;
  const summary = [example, weekday ? t("looksWeek", { day: weekday }) : null].filter(
    (part) => part !== null,
  );
  // What the browser did not say has to be chosen, and what is wrong has to be seen.
  const [rest, setRest] = useState<boolean | null>(null);
  const needed =
    mounted &&
    Boolean(!timezone || timezoneError || errors.locale || errors.formatLocale || errors.weekStart);
  const unfolded = needed || (rest ?? false);
  const addressShown = Boolean(errors.slug) || slugTouched;

  const languages = useMemo(() => {
    const names = new Intl.DisplayNames([uiLocale], { type: "language" });
    return LOCALES.map((l) => ({ value: l, label: names.of(l) ?? l }));
  }, [uiLocale]);

  const rename = (typed: string) => {
    setName(typed);
    if (!slugTouched && slugEditable) setSlug(slugify(typed));
  };
  const nameTyped = useTypedBefore(rename);
  const nameField = (
    <Field id="ws-name" label={t("name")} error={errors.name}>
      <input
        ref={nameTyped}
        id="ws-name"
        name="name"
        required
        maxLength={80}
        value={name}
        onChange={(e) => rename(e.target.value)}
        className={inputClass}
        {...describedBy("ws-name", errors.name)}
      />
    </Field>
  );
  const slugField = (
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
  );
  const timezoneField = (
    <Field id="ws-timezone" label={t("timezone")} error={timezoneError}>
      <KeptSelect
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
      </KeptSelect>
    </Field>
  );
  const localeField = (
    <Field id="ws-locale" label={t("locale")} error={errors.locale}>
      <KeptSelect
        id="ws-locale"
        name="locale"
        required
        value={locale}
        onChange={(e) => setLocale(e.target.value)}
        className={inputClass}
        {...describedBy("ws-locale", errors.locale)}
      >
        {languages.map((l) => (
          <option key={l.value} value={l.value}>
            {l.label}
          </option>
        ))}
      </KeptSelect>
    </Field>
  );
  const formatField = (
    <Field
      id="ws-format-locale"
      label={t("formatLocale")}
      hint={formatHint}
      error={errors.formatLocale}
    >
      <KeptSelect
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
      </KeptSelect>
    </Field>
  );
  const currencyField = (
    <Field id="ws-currency" label={t("currency")} error={errors.currency}>
      <KeptSelect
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
      </KeptSelect>
    </Field>
  );
  const weekField = (
    <Field id="ws-week" label={t("weekStart")} error={errors.weekStart}>
      <KeptSelect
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
      </KeptSelect>
    </Field>
  );

  if (brief) {
    return (
      <div className="flex flex-col gap-4">
        {nameField}
        {/* The address is that of the name. It is only asked for when the name gives none. */}
        {addressShown ? slugField : <input type="hidden" name="slug" value={slug} />}
        {currencyField}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 text-body">
            <p className="font-emphasis">{t("looks")}</p>
            <p className="text-support text-muted-foreground">
              {summary.length > 0 ? summary.join(" · ") : null}
            </p>
          </div>
          <button
            type="button"
            aria-expanded={unfolded}
            aria-controls="ws-rest"
            onClick={() => setRest(!unfolded)}
            className="shrink-0 text-support text-primary underline underline-offset-2"
          >
            {unfolded ? t("looksDone") : t("looksChange")}
          </button>
        </div>
        {/* Hidden and not removed: what was guessed is submitted all the same. */}
        <div
          id="ws-rest"
          hidden={!unfolded}
          className={unfolded ? "grid gap-4 sm:grid-cols-2" : ""}
        >
          {localeField}
          {formatField}
          {timezoneField}
          {weekField}
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {nameField}
      {slugField}
      <div className="grid gap-4 sm:grid-cols-2">
        {timezoneField}
        {localeField}
        {formatField}
        {currencyField}
        {weekField}
      </div>
    </div>
  );
}

"use client";

import type { LeadPoint } from "@mixto/widgets-kit/lead-figures";
import { useTranslations } from "next-intl";

/** With more bars than these, the ones behind are lost: only the current period is drawn. */
const COMPARED_MOST = 31;
/** How many dates are written under the bars. */
const DATES = 6;

/**
 * How a figure is coming along, one bar per date, with the same date of the period before behind it
 * (ADR 0306). They all start at zero. Pointing at one says its value; whoever does not see the chart
 * has its table.
 */
export function Bars({
  label,
  points,
  before,
}: {
  label: string;
  points: readonly LeadPoint[];
  /** The period before. It is only drawn if it has as many dates: if not, they do not match. */
  before: readonly LeadPoint[];
}) {
  const t = useTranslations("home.chart");
  const compared =
    before.length === points.length && points.length <= COMPARED_MOST ? before : undefined;
  const values = [...points, ...(compared ?? [])].map((point) => point.value);
  const top = Math.max(0, ...values);
  const low = Math.min(0, ...values);
  const span = top - low || 1;
  const percent = (value: number) => `${Math.round(value * 1000) / 10}%`;
  const place = (value: number) => ({
    bottom: percent((Math.min(value, 0) - low) / span),
    height: percent(Math.abs(value) / span),
  });
  const step = Math.ceil(points.length / DATES);
  return (
    <figure className="m-0 flex flex-col gap-2.5">
      <div aria-hidden className="flex h-44">
        {points.map((point, at) => {
          const other = compared?.[at];
          // Beside its column, on the side where there is room: it does not cover the figures.
          const edge = at < points.length / 2 ? "left-full ml-1" : "right-full mr-1";
          return (
            <div
              key={point.at}
              className="group/bar relative flex min-w-0 flex-1 flex-col rounded-theme-small hover:bg-accent"
            >
              <div className="relative min-h-0 flex-1">
                {other === undefined ? null : (
                  <span
                    style={place(other.value)}
                    className="absolute inset-x-[18%] rounded-t-theme bg-border-strong transition-[height,bottom]"
                  />
                )}
                <span
                  style={place(point.value)}
                  className={`grow-bar absolute rounded-t-theme bg-primary transition-[height,bottom] ${
                    compared === undefined ? "inset-x-[14%]" : "inset-x-[31%]"
                  }`}
                />
                <span
                  className={`pointer-events-none absolute top-0 hidden rounded-theme bg-foreground px-2.5 py-1.5 text-caption whitespace-nowrap text-background shadow-floating layer-sticky group-hover/bar:block ${edge}`}
                >
                  <span className="block opacity-70">{point.at}</span>
                  <span className="numeric font-strong">{point.text}</span>
                  {other === undefined ? null : (
                    <span className="numeric opacity-70"> {t("was", { value: other.text })}</span>
                  )}
                </span>
              </div>
              <span className="relative h-6 text-caption text-muted-foreground">
                {at % step === 0 ? (
                  <span
                    className={`absolute bottom-0 whitespace-nowrap ${(at / step) % 2 === 1 ? "hidden @lg:inline" : ""} ${
                      at === 0 || points.length >= 14 ? "left-0" : "left-1/2 -translate-x-1/2"
                    }`}
                  >
                    {point.at}
                  </span>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
      {compared === undefined ? null : (
        <figcaption className="flex gap-4 text-caption text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-theme-small bg-primary" />
            {t("current")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-theme-small bg-border-strong" />
            {t("before")}
          </span>
        </figcaption>
      )}
      <div className="sr-only">
        <table>
          <caption>{label}</caption>
          <thead>
            <tr>
              <th scope="col">{t("date")}</th>
              <th scope="col">{t("current")}</th>
              {compared === undefined ? null : <th scope="col">{t("before")}</th>}
            </tr>
          </thead>
          <tbody>
            {points.map((point, at) => (
              <tr key={point.at}>
                <th scope="row">{point.at}</th>
                <td>{point.text}</td>
                {compared === undefined ? null : <td>{compared[at]?.text}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

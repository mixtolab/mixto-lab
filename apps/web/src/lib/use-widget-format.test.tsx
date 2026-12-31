/**
 * A page in one language (ADR 0372): what the widgets of a screen receive to write with, from the
 * screen language and the format of the workspace.
 */
import type { WidgetFormat } from "@mixto/widgets";
import { useChartValues } from "@mixto/widgets-kit/chart";
import { periodSummary } from "@mixto/widgets-kit/control-text";
import { writers } from "@mixto/widgets-kit/numbers";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ChartFormatProvider,
  useChartFormatEnvironment,
} from "@/components/charts/chart-format-provider";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import { dataLocale } from "./format";
import { useWidgetFormat } from "./use-widget-format";

const plain = (text: string) => text.replace(/\s/gu, " ");
const MONTHS = ["2026-10-01", "2026-11-01", "2026-12-01"];
const PERIOD = { kind: "fixed", from: "2026-10-05", to: "2026-12-27" } as const;

interface Found {
  format?: WidgetFormat;
  axis?: string[];
  shell?: string[];
}

const axisOf = (values: ReturnType<typeof useChartValues>) =>
  MONTHS.map(values.format.dateAxis(MONTHS) ?? String);

/** Leaves in `into` what a page writes with, and what a chart of the app does. */
function Probe({ locale, space, into }: { locale: string; space: string; into: Found }) {
  const environment = { locale, timeZone: "America/Santiago", currency: "CLP", weekStart: 1 };
  const format = useWidgetFormat(environment, space);
  into.format = format;
  into.axis = axisOf(useChartValues(format.environment, format.reasonText));
  into.shell = axisOf(useChartValues(useChartFormatEnvironment(), format.reasonText));
  return null;
}

/** What a page says with a screen language and the settings of its workspace. */
function said(ui: "es" | "en", space: { locale: string; formatLocale: string | null }) {
  const locale = dataLocale(space);
  const found: Found = {};
  renderToStaticMarkup(
    <NextIntlClientProvider locale={ui} messages={ui === "es" ? es : en} timeZone="Etc/UTC">
      <ChartFormatProvider
        locale={locale}
        fallbackLocale={space.locale}
        timeZone="America/Santiago"
        currency="CLP"
        weekStart={1}
      >
        <Probe locale={locale} space={space.locale} into={found} />
      </ChartFormatProvider>
    </NextIntlClientProvider>,
  );
  const { format, axis, shell } = found;
  if (format === undefined) throw new Error("the page was not drawn");
  const write = writers(format);
  const { locale: figures, words, weekStart } = format.environment;
  const calendar = { locale: figures, words, weekStart, today: "2026-12-31" };
  const period = periodSummary(PERIOD, (key) => key, write.of, calendar);
  const column = { name: "monto", type: "integer", role: null } as const;
  return {
    period: plain(period.title),
    axis: axis?.map(plain),
    shell: shell?.map(plain),
    figure: plain(write.of(column)(1234568)),
    day: plain(write.of({ ...column, type: "date" }, { dateStyle: "short" })("2026-12-26")),
  };
}

describe("a page says its dates in the language of the screen", () => {
  it("English with the format of Chile", () => {
    expect(said("en", { locale: "es", formatLocale: "es-CL" })).toEqual({
      period: "Oct 5 – Dec 27",
      axis: ["Oct 2026", "Nov", "Dec"],
      shell: ["Oct 2026", "Nov", "Dec"],
      figure: "1.234.568",
      day: "26-12-26",
    });
  });

  it("Spanish with the format of India", () => {
    expect(said("es", { locale: "en", formatLocale: "en-IN" })).toMatchObject({
      period: "5 oct – 27 dic",
      axis: ["oct 2026", "nov", "dic"],
      figure: "12,34,568",
      day: "26/12/26",
    });
  });

  it("English with the format of Germany", () => {
    expect(said("en", { locale: "en", formatLocale: "de-DE" })).toMatchObject({
      period: "Oct 5 – Dec 27",
      axis: ["Oct 2026", "Nov", "Dec"],
      figure: "1.234.568",
      day: "26.12.26",
    });
  });

  it("in one same language, it is all of its country", () => {
    expect(said("es", { locale: "es", formatLocale: "es-CL" })).toMatchObject({
      period: "5 de oct al 27 de dic",
      figure: "1.234.568",
      day: "26-12-26",
    });
  });

  it("without a chosen format, the figures go as the workspace and the words as the screen", () => {
    expect(said("en", { locale: "es", formatLocale: null })).toMatchObject({
      period: "Oct 5 – Dec 27",
      figure: "1.234.568",
      day: "26/12/26",
    });
    expect(said("es", { locale: "es", formatLocale: null }).period).toBe("5 oct – 27 dic");
  });
});

/** What the tests of the heat map share: its data, its room and how it is drawn without a page. */
import { readFileSync } from "node:fs";
import { factoryTheme } from "@mixto/core";
import type {
  WidgetColumn,
  WidgetInteractions,
  WidgetResult,
  WidgetViewProps,
} from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

export const roomOf = (width: number): PlotRoom => ({
  width,
  inset: 20,
  names: [64, 80, 96, 112, 128, 144, 160, 176, 192, 208, 224],
  margins: { none: 0, tiny: 8, small: 16, medium: 32, large: 64, huge: 144 },
  widthOf: (text) => text.length * 7,
});

export const dimension = (name: string, more: Partial<WidgetColumn> = {}): WidgetColumn => ({
  name,
  type: "text",
  role: "dimension",
  ...more,
});
export const measure = (name: string, more: Partial<WidgetColumn> = {}): WidgetColumn => ({
  name,
  type: "integer",
  role: "measure",
  agg: "sum",
  ...more,
});

export const resultOf = (
  columns: readonly WidgetColumn[],
  rows: WidgetResult["rows"],
  slots: WidgetResult["slots"],
  more: Partial<WidgetResult> = {},
): WidgetResult => ({
  columns,
  rows,
  slots,
  restRow: null,
  rowsBeforeLimit: rows.length,
  truncated: false,
  ...more,
});

/** A map of `[across, down, value]`. */
export const mapOf = (
  rows: WidgetResult["rows"],
  value: WidgetColumn = measure("seen", { label: "Seen" }),
  x: WidgetColumn = dimension("when"),
  more: Partial<WidgetResult> = {},
): WidgetResult =>
  resultOf(
    [x, dimension("where"), value],
    rows,
    { x: [x.name], y: ["where"], value: [value.name] },
    more,
  );

const texts = (language: string): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
  );
const MESSAGES = { en: texts("en"), es: texts("es") };
export type Language = keyof typeof MESSAGES;

/** With the texts and the theme of the app. A text that is missing fails. */
export function markup(children: ReactNode, language: Language = "en"): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={language}
      messages={MESSAGES[language]}
      timeZone="UTC"
      onError={(error) => {
        throw error;
      }}
    >
      <ChartThemeProvider tokens={factoryTheme}>{children}</ChartThemeProvider>
    </NextIntlClientProvider>,
  );
}

export const textOf = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

/** With no currency of its own: the amounts of these tests say theirs in their column. */
export const ENVIRONMENT = { locale: "en", timeZone: "UTC", weekStart: 1 } as const;

export interface Drawn {
  readonly language?: Language;
  readonly extra?: Readonly<Record<string, WidgetResult>>;
  readonly interactions?: WidgetInteractions;
}

export function propsOf(
  main: WidgetResult,
  options: unknown,
  { language = "en", extra = {}, interactions }: Drawn = {},
): WidgetViewProps<ReactNode> {
  return {
    id: "a",
    type: "heatmap",
    options,
    data: { main, extra },
    locale: language,
    format: {
      environment: { ...ENVIRONMENT, locale: language },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
    ...(interactions ? { interactions } : {}),
  };
}

export function drawWith(
  heatmap: (props: WidgetViewProps<ReactNode>) => ReactNode,
  main: WidgetResult,
  options: unknown = {},
  more: Drawn = {},
) {
  const html = markup(heatmap(propsOf(main, options, more)), more.language);
  return { html, text: textOf(html) };
}

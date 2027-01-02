/** What the tests of this piece share: its data, its texts and how it is drawn without a page. */
import { readFileSync } from "node:fs";
import { factoryTheme } from "@mixto/core";
import type {
  WidgetColumn,
  WidgetData,
  WidgetInteractions,
  WidgetResult,
  WidgetViewProps,
} from "@mixto/widgets";
import { ChartThemeProvider } from "@mixto/widgets-kit/chart-tokens";
import { writers } from "@mixto/widgets-kit/numbers";
import type { PlotRoom } from "@mixto/widgets-kit/plot-columns";
import { NextIntlClientProvider, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { type FindingsOptions, readOptions } from "./options";
import { type Edition, editionOf, type Reading, readFindings } from "./read";
import { isByAmount, type Sayer, sayerOf } from "./say";

export const roomOf = (width: number): PlotRoom => ({
  width,
  inset: 14,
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

/** Some dates in a row, from one: as many days, weeks, months or years apart as asked. */
export function datesFrom(
  first: string,
  count: number,
  every: "day" | "week" | "month" | "quarter" | "year" = "month",
): readonly string[] {
  return Array.from({ length: count }, (_, at) => {
    const day = new Date(`${first}T00:00:00Z`);
    if (every === "day" || every === "week") {
      day.setUTCDate(day.getUTCDate() + at * (every === "day" ? 1 : 7));
    } else {
      day.setUTCMonth(day.getUTCMonth() + at * { month: 1, quarter: 3, year: 12 }[every]);
    }
    return day.toISOString().slice(0, 10);
  });
}

type Values = readonly (number | null)[];
export interface Asked {
  readonly dates?: readonly string[];
  readonly goals?: Readonly<Record<string, Values | number>>;
  readonly who?: WidgetColumn;
  readonly when?: WidgetColumn;
  readonly value?: WidgetColumn;
  readonly goal?: WidgetColumn;
  readonly more?: Partial<WidgetResult>;
}

/** What each one was each time. A time without a figure brings no row, like in a source. */
export function resultOf(each: Readonly<Record<string, Values>>, asked: Asked = {}): WidgetResult {
  const longest = Math.max(1, ...Object.values(each).map(({ length }) => length));
  const { dates = datesFrom("2025-01-01", longest), goals } = asked;
  const who = asked.who ?? dimension("who", { label: "Library" });
  const when = asked.when ?? dimension("day", { label: "Date", type: "date" });
  const value = asked.value ?? measure("loans", { label: "Loans" });
  const goal = asked.goal ?? { ...value, name: "goal", label: "Goal" };
  const rows = Object.entries(each).flatMap(([name, values]) =>
    values.flatMap((one, at) => {
      if (one === null) return [];
      const aim = goals?.[name];
      const due = typeof aim === "number" ? aim : (aim?.[at] ?? null);
      return [[name, dates[at], one, ...(goals ? [due] : [])]];
    }),
  );
  return {
    columns: [who, when, value, ...(goals ? [goal] : [])],
    rows,
    slots: {
      member: [who.name],
      axis: [when.name],
      value: [value.name],
      ...(goals ? { goal: [goal.name] } : {}),
    },
    restRow: null,
    rowsBeforeLimit: rows.length,
    truncated: false,
    ...asked.more,
  };
}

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
    .replace(/ ([.,:;])/g, "$1")
    .trim();

export interface Drawn {
  readonly language?: Language;
  readonly data?: Partial<WidgetData>;
  readonly interactions?: WidgetInteractions;
  readonly weekStart?: number;
}

export function propsOf(
  main: WidgetResult | null,
  options: unknown,
  { language = "en", data = {}, interactions, weekStart = 1 }: Drawn = {},
): WidgetViewProps<ReactNode> {
  return {
    id: "a",
    type: "findings",
    options,
    data: main && { main, extra: {}, ...data },
    locale: language,
    format: {
      environment: { locale: language, timeZone: "UTC", weekStart },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
    ...(interactions ? { interactions } : {}),
  };
}

export function drawWith(
  piece: (props: WidgetViewProps<ReactNode>) => ReactNode,
  main: WidgetResult | null,
  options: unknown = {},
  more: Drawn = {},
) {
  const html = markup(piece(propsOf(main, options, more)), more.language);
  return { html, text: textOf(html) };
}

/** What the piece knows of its data and how it says it: what each part of it starts from. */
export interface Known {
  readonly reading: Reading;
  readonly edition: Edition;
  readonly say: Sayer;
  readonly chosen: FindingsOptions;
}

/** The texts of the app are only to be had inside something that is drawn. */
function Reader({
  main,
  options,
  more,
  today,
  tell,
}: {
  main: WidgetResult;
  options: unknown;
  more: Drawn;
  today: string | undefined;
  tell: (known: Known) => void;
}) {
  const t = useTranslations("widgets.findings");
  const shared = useTranslations("widgets.shared");
  const chosen = readOptions(options);
  const { format, locale } = propsOf(main, options, more);
  const write = writers(format);
  const data = { main, extra: {}, ...more.data };
  const { weekStart } = format.environment;
  const reading = readFindings(data, chosen, write.comparable, { weekStart, today });
  const say = sayerOf({ reading, chosen, write, format, t, shared, locale });
  tell({
    reading,
    say,
    chosen,
    edition: editionOf(reading, chosen, isByAmount(reading, chosen, write)),
  });
  return null;
}

export function knownOf(
  main: WidgetResult,
  options: unknown = {},
  { today, ...more }: Drawn & { today?: string } = {},
): Known {
  const known: Known[] = [];
  markup(
    <Reader
      main={main}
      options={options}
      more={more}
      today={today}
      tell={(one) => known.push(one)}
    />,
    more.language,
  );
  const [first] = known;
  if (!first) throw new Error("Nothing was read.");
  return first;
}

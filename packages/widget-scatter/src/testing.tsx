/** What the tests of the scatter share: its data, its room and how it is drawn without a page. */
import { readFileSync } from "node:fs";
import { factoryTheme } from "@mixto/core";
import type {
  WidgetColumn,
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
import { readOptions, type ScatterOptions } from "./options";
import { loudOf, type Point, type Reading, readScatter } from "./read";
import { namesOf, type Sayer, sayerOf } from "./say";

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

/** Always the same ones: a figure that changes from one run to the next would prove nothing. */
export function dice(seed = 7): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

/** A scatter of `[name, group, across, up]`. */
export const pointsOf = (
  rows: WidgetResult["rows"],
  x: WidgetColumn = measure("visits", { label: "Visits" }),
  y: WidgetColumn = measure("returns", { label: "Returns", type: "decimal" }),
  more: Partial<WidgetResult> = {},
): WidgetResult =>
  resultOf(
    [dimension("who", { label: "Library" }), dimension("kind", { label: "Kind" }), x, y],
    rows,
    { x: [x.name], y: [y.name], label: ["who"], group: ["kind"] },
    more,
  );

const KINDS = ["Town", "School", "Mobile", "Archive", "Campus"];
/** As many as asked, that follow a line, with two of them far from it: one over and one under. */
export const following = (count: number, kinds = KINDS.length): unknown[][] => {
  const next = dice();
  return Array.from({ length: count }, (_, at) => {
    const across = Math.round(200 + next() * 4000);
    const away = at === 3 ? 90 : at === 6 ? -70 : (next() - 0.5) * 16;
    return [
      `Library ${at + 1}`,
      KINDS[at % kinds] ?? null,
      across,
      Math.round((120 + across / 40 + away) * 10) / 10,
    ];
  });
};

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
    type: "scatter",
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
  scatter: (props: WidgetViewProps<ReactNode>) => ReactNode,
  main: WidgetResult,
  options: unknown = {},
  more: Drawn = {},
) {
  const html = markup(scatter(propsOf(main, options, more)), more.language);
  return { html, text: textOf(html) };
}

/** What a scatter knows of its data and how it says it: what each part of it starts from. */
export interface Known {
  readonly reading: Reading;
  readonly say: Sayer;
  readonly chosen: ScatterOptions;
  readonly loud: readonly Point[];
}

/** The texts of the app are only to be had inside something that is drawn. */
function Reader({
  main,
  options,
  language,
  tell,
}: {
  main: WidgetResult;
  options: unknown;
  language: Language;
  tell: (known: Known) => void;
}) {
  const t = useTranslations("widgets.scatter");
  const shared = useTranslations("widgets.shared");
  const chosen = readOptions(options);
  const write = writers(propsOf(main, options, { language }).format);
  const columnOf = (slot: string) =>
    main.columns.find(({ name }) => name === main.slots[slot]?.[0]);
  const columns = { label: columnOf("label"), group: columnOf("group") };
  const reading = readScatter(main, chosen, namesOf(write, columns, t, shared));
  const say = sayerOf({ reading, chosen, write, t, shared, locale: language });
  tell({ reading, say, chosen, loud: loudOf(reading, chosen.star) });
  return null;
}

export function knownOf(
  main: WidgetResult,
  options: unknown = {},
  language: Language = "en",
): Known {
  const known: Known[] = [];
  markup(
    <Reader main={main} options={options} language={language} tell={(one) => known.push(one)} />,
    language,
  );
  const [first] = known;
  if (!first) throw new Error("Nothing was read.");
  return first;
}

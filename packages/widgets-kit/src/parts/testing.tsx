/**
 * What the tests of the widgets of parts share: their data, their room and how they are drawn
 * without a page, with the texts and the theme of the app.
 */
import { readFileSync } from "node:fs";
import { factoryTheme } from "@mixto/core";
import type {
  WidgetColumn,
  WidgetData,
  WidgetInteractions,
  WidgetResult,
  WidgetViewProps,
} from "@mixto/widgets";
import { NextIntlClientProvider, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChartThemeProvider } from "../chart-tokens";
import { type PartsOptions, readPartsOptions } from "./options";
import { type Reading, readParts } from "./reading";
import type { Letter, Room } from "./room";
import { type PartsWords, type Sayer, sayerOf } from "./say";
import { partsWriters } from "./writers";

const letter = (size: number, line: number): Letter => ({
  size,
  line,
  widthOf: (text) => text.length * size * 0.52,
});
export const roomOf = (width: number, height: number): Room => ({
  width,
  height,
  inset: 14,
  letters: {
    display: letter(22, 26),
    title: letter(18, 24),
    heading: letter(16, 22),
    subtitle: letter(15, 20),
    small: letter(13, 18),
    row: letter(13, 18),
    caption: letter(12, 16),
  },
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

/** `[name, now, before]`, or `[name, inside, now, before]`; without a before, nothing is compared. */
export interface Given {
  readonly rows: readonly (readonly unknown[])[];
  readonly value?: WidgetColumn;
  readonly category?: WidgetColumn;
  readonly within?: WidgetColumn;
  readonly compared?: boolean;
  /** What it is compared with is not another period, but this other column. */
  readonly against?: WidgetColumn;
  /** The row that gathers what the cap left out. */
  readonly rest?: { readonly row: number; readonly of: number };
  readonly inProgress?: boolean;
  /** What the source says of everything: now and before. */
  readonly whole?: readonly [unknown, unknown?] | null;
  /** And of each part, when something else cuts it too. */
  readonly parts?: readonly (readonly unknown[])[];
}

const PERIODS = {
  current: { from: "2031-02-01", to: "2031-02-28" },
  comparison: { from: "2031-01-01", to: "2031-01-31" },
};

export function dataOf({
  rows,
  value = measure("loans", { label: "Loans" }),
  category = dimension("library", { label: "Library" }),
  within,
  compared = false,
  against: other,
  rest,
  inProgress = false,
  whole,
  parts,
}: Given): WidgetData {
  const against = (values: readonly unknown[]): Partial<WidgetResult> => {
    if (!compared) return {};
    const found = { measures: [value.name], values: values.map((before) => [before ?? null]) };
    return {
      comparison: other
        ? { ...found, against: { kind: "measure", field: other.name }, periods: null }
        : {
            ...found,
            against: { kind: "previous_period" },
            periods: { ...PERIODS, inProgress },
          },
    };
  };
  const result = (
    columns: readonly WidgetColumn[],
    all: readonly (readonly unknown[])[],
    slots: WidgetResult["slots"],
    more: Partial<WidgetResult> = {},
  ): WidgetResult => ({
    columns: other ? [...columns, other] : columns,
    rows: all.map((row) => [
      ...row.slice(0, columns.length),
      ...(other ? [row[columns.length] ?? null] : []),
    ]),
    slots,
    restRow: null,
    rowsBeforeLimit: all.length,
    truncated: false,
    ...against(all.map((row) => row[columns.length])),
    ...more,
  });
  const by = within ? [category, within] : [category];
  const main = result(
    [...by, value],
    rows,
    {
      category: [category.name],
      ...(within ? { within: [within.name] } : {}),
      value: [value.name],
    },
    rest ? { restRow: rest.row, rowsBeforeLimit: rows.length - 1 + rest.of } : {},
  );
  return {
    main,
    extra: {},
    ...(whole === undefined && parts === undefined
      ? {}
      : {
          wholes: {
            ...(whole === undefined
              ? {}
              : { whole: whole && result([value], [whole], { value: [value.name] }) }),
            ...(parts === undefined
              ? {}
              : {
                  parts: result([category, value], parts, {
                    category: [category.name],
                    value: [value.name],
                  }),
                }),
          },
        }),
  };
}

const ENVIRONMENT = { locale: "en", timeZone: "UTC", weekStart: 1 } as const;
export type Language = "en" | "es";
const formatOf = (language: Language): WidgetViewProps<ReactNode>["format"] => ({
  environment: { ...ENVIRONMENT, locale: language },
  reasonText: (reason) => `(${reason})`,
});
export const write = partsWriters(formatOf("en"));
export const read = (given: Given): Reading => readParts(dataOf(given), write.comparable);

const texts = (language: Language): Record<string, unknown> =>
  JSON.parse(
    readFileSync(
      new URL(`../../../../apps/web/messages/${language}.json`, import.meta.url),
      "utf8",
    ),
  );
const MESSAGES = { en: texts("en"), es: texts("es") };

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

export interface Saying<Options> {
  readonly reading: Reading;
  readonly chosen: Options;
  readonly say: Sayer;
}
/**
 * How everything of some parts is said, with the texts of the app. `readOptions`: that of the widget,
 * when it has more of them.
 */
export function saying(given: Given, options?: object): Saying<PartsOptions>;
export function saying<Options extends PartsOptions>(
  given: Given,
  options: object,
  readOptions: (options: unknown) => Options,
): Saying<Options>;
export function saying(
  given: Given,
  options: object = {},
  readOptions: (options: unknown) => PartsOptions = readPartsOptions,
): Saying<PartsOptions> {
  const reading = read(given);
  const chosen = readOptions(options);
  const heard: Sayer[] = [];
  markup(<Listen hear={(words) => heard.push(sayerOf({ reading, chosen, write, ...words }))} />);
  const [say] = heard;
  if (!say) throw new Error("nothing was said");
  return { reading, chosen, say };
}

function Listen({ hear }: { hear: (words: PartsWords) => void }) {
  const t = useTranslations("widgets.parts");
  const figures = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  hear({ t, figures, shared });
  return null;
}

/** What is read of it: the texts between its tags. */
export const textOf = (html: string) =>
  Array.from(`>${html}<`.matchAll(/>([^<>]+)</g), ([, text = ""]) => text)
    .join(" ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

export interface Drawn {
  readonly language?: Language;
  readonly interactions?: WidgetInteractions;
}

export function propsOf(
  given: Given,
  options: unknown = {},
  { language = "en", interactions }: Drawn = {},
): WidgetViewProps<ReactNode> {
  return {
    id: "a",
    type: "parts",
    options,
    data: dataOf(given),
    locale: language,
    format: formatOf(language),
    areas: {},
    ...(interactions ? { interactions } : {}),
  };
}

/**
 * The manifest: what a connector declares about itself. It is plain data, without functions: it can
 * be sent through the API as it is, and the interface and the engine read it without ever asking
 * which source it is.
 *
 * - Identity: `id`, `version`, name and description in each language, icon.
 * - `family`: how the source is queried. `sql`: the source runs the query. `tabular` and `api`: the
 *   source delivers rows and the query runs afterwards, over our own store.
 * - `config`: the connection fields, with which are secrets.
 * - `dialect` (only `sql`): how names are quoted and how they are escaped, how texts are escaped,
 *   what separates two statements, how parameters are written (and with what type name) and how a
 *   result is limited.
 * - `resource` (only `tabular` and `api`): the fields that define what is read, and whether a
 *   person uploads the content: with which extensions, and which of them are text and in which
 *   encodings.
 * - `capabilities`: what the connector knows how to do. The engine uses only what is declared.
 * - `requirements`: what it demands of the installation.
 * - `settingsVersion`: the version of what is stored of this connector (connection data and options
 *   of a resource). Changing those fields demands raising it and delivering the conversion.
 */
import { AppError } from "@mixto/core";
import { z } from "zod";
import {
  type ConnectorField,
  type FieldValuesOf,
  fieldListProblems,
  fieldListSchema,
  type ResourceField,
} from "./fields";
import { hasControlCharacters, type LocalizedText, localizedTextSchema } from "./text";
import {
  isTextEncoding,
  TEXT_ENCODINGS,
  type TextEncoding,
  unknownEncodingProblem,
} from "./uploads";
import { isInstant } from "./values";

/**
 * Version of this contract. A connector says which one it was written for.
 *
 * Version 2 (ADR 0066) asks every dialect for two more pieces of data, without a default value: how
 * it escapes texts (`stringEscape`) and what separates two statements (`statementSeparator`).
 *
 * Version 3 (ADR 0100) asks every upload (`resource.upload`) to say, without a default value, which
 * of its extensions are text and in which encodings (`text`).
 */
export const CONNECTOR_CONTRACT_VERSION = 3;

export const CONNECTOR_FAMILIES = ["sql", "tabular", "api"] as const;
export type ConnectorFamily = (typeof CONNECTOR_FAMILIES)[number];

/**
 * What a connector can know how to do:
 * - `catalog`: list the source's resources with their columns.
 * - `estimate`: say how much a query would cost without running it.
 * - `cancel`: on cancelling, the query is also stopped at the source.
 * - `streaming`: delivers the rows as they arrive, without having the whole result in memory.
 * - `read_only_session`: even if the credential can write, the session rejects, without running it,
 *   every statement that is not a read. The one that decides what a read is is the source: either
 *   it opens the session in read-only mode, or it classifies each statement before running it and
 *   the connector rejects the one that is not a read (and the one the source did not classify). A
 *   connector filter that reads the query text does not count: it is not declared because of that.
 * - `async_jobs`: launches a query and collects it later, even from another session.
 */
export const CAPABILITIES = [
  "catalog",
  "estimate",
  "cancel",
  "streaming",
  "read_only_session",
  "async_jobs",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** Capabilities that only exist when the source runs the query. */
export const SQL_ONLY_CAPABILITIES: readonly Capability[] = [
  "estimate",
  "read_only_session",
  "async_jobs",
];

/**
 * What a connector can demand of the installation:
 * - `outbound_network`: going out to the network.
 * - `native_binaries`: running programs compiled for the machine.
 * - `local_disk`: a disk where temporary files can be written.
 * - `local_files`: reading files of the server where the installation runs. It is that of a local
 *   source, which does not go out to the network: a file or a database embedded on the same server.
 */
export const REQUIREMENTS = [
  "outbound_network",
  "native_binaries",
  "local_disk",
  "local_files",
] as const;
export type Requirement = (typeof REQUIREMENTS)[number];

// ── Dialect ───────────────────────────────────────────────────────────────────────────

export const IDENTIFIER_QUOTES = ["double_quote", "backtick", "bracket"] as const;
export type IdentifierQuote = (typeof IDENTIFIER_QUOTES)[number];

/**
 * How the closing quote is written inside a quoted name:
 * - `doubled`: it is repeated (`""`). For this source the backslash is just another character.
 * - `backslash`: a backslash is put before it, and the backslash is also escaped. It is that of
 *   every source that reads the backslash as an escape inside a quoted name, even if it also
 *   accepts the repeated quote.
 *
 * It is declared by looking at the source's documentation, not by likeness to another: with the
 * wrong style, a name built on purpose closes the quotes and goes on as a query.
 */
export const IDENTIFIER_ESCAPES = ["doubled", "backslash"] as const;
export type IdentifierEscape = (typeof IDENTIFIER_ESCAPES)[number];

/**
 * How the closing quote is written inside a text between single quotes:
 * - `doubled`: it is repeated (`''`). For this source the backslash is just another character.
 * - `backslash`: a backslash is put before it, and the backslash is also escaped. It is that of
 *   every source that reads the backslash as an escape inside a text, even if it also accepts the
 *   repeated quote.
 *
 * It does not have to be the same as that of names (`identifierEscape`): there are sources that
 * repeat the quote in names and read the backslash in texts. It is declared by looking at the
 * source's documentation. The analyzer and the read-only filter read the query with it: with the
 * wrong style, what the source reads as a query they read as text.
 */
export const STRING_ESCAPES = ["doubled", "backslash"] as const;
export type StringEscape = (typeof STRING_ESCAPES)[number];

/**
 * What separates two statements in the source:
 * - `semicolon`: a semicolon is needed. Two statements in a row without it are an error.
 * - `optional`: a space or a line break is enough. In a source like this the read-only filter also
 *   rejects the words that open a statement (`drop`, `create`, `exec`...).
 *
 * It is declared by looking at the source's documentation: with `semicolon` in a source that does
 * not ask for it, a second statement passes the filter written behind a read.
 */
export const STATEMENT_SEPARATORS = ["semicolon", "optional"] as const;
export type StatementSeparator = (typeof STATEMENT_SEPARATORS)[number];

/**
 * How the source receives the values of a query. The engine never pastes a value into the text:
 * - `numbered`: placeholders with a number, `$1`, `$2`.
 * - `positional`: one `?` placeholder per value, in order.
 * - `named`: placeholders with a name, `@p1`.
 * - `inline`: the source has no parameters. The connector delivers `literal`, its escape function,
 *   and the engine writes each value with it.
 */
export type ParameterStyle =
  | { readonly style: "numbered"; readonly prefix: string }
  | { readonly style: "positional" }
  | { readonly style: "named"; readonly prefix: string }
  | { readonly style: "inline" };

/**
 * The types of a parameter that can carry the name of their type in the source. They are the types
 * of a parameter minus text, which never carries it (that way it can still be compared with a
 * column of another type that is written as text, like an identifier). `datetime` splits in two,
 * because in the source they are usually two types: `instant` is the one ending in `Z` (an instant,
 * in UTC) and `datetime`, the clock time without zone.
 */
export const PARAMETER_TYPE_KEYS = [
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "datetime",
  "instant",
  "time",
] as const;
export type ParameterTypeKey = (typeof PARAMETER_TYPE_KEYS)[number];

/**
 * How the type of each parameter is called in the source: `{ integer: "bigint" }`. With the name
 * declared, the placeholder goes with its type, in the standard form: `CAST($1 AS bigint)`. That
 * way a parameter is of the type that was declared even if it has no column next to it to give it
 * one (`{{a}} < {{b}}`, `select {{n}}`).
 *
 * It is declared by the source that receives the values as text and guesses their type by the
 * place. One that receives the type through its protocol declares nothing. The type that is missing
 * goes with the bare placeholder.
 */
export type ParameterTypes = { readonly [K in ParameterTypeKey]?: string };

/**
 * How the source is asked for a shorter result:
 * - `limit`: with `LIMIT n` at the end.
 * - `fetch_first`: with `FETCH FIRST n ROWS ONLY` at the end.
 * - `top`: with `TOP (n)` after `SELECT`.
 * - `none`: the query is not rewritten. In all cases the engine still stops reading when it reaches
 *   the limit.
 */
export const ROW_LIMIT_STYLES = ["limit", "fetch_first", "top", "none"] as const;
export type RowLimitStyle = (typeof ROW_LIMIT_STYLES)[number];

export interface SqlDialect {
  /** Name of the SQL variant, for whoever writes the query: a person or the agent. */
  readonly name: string;
  readonly identifierQuote: IdentifierQuote;
  readonly identifierEscape: IdentifierEscape;
  readonly stringEscape: StringEscape;
  readonly statementSeparator: StatementSeparator;
  readonly parameters: ParameterStyle;
  /** Only with parameter placeholders: an `inline` dialect writes the value with `literal`. */
  readonly parameterTypes?: ParameterTypes;
  readonly rowLimit: RowLimitStyle;
  /**
   * How many values the source admits in a query (ADR 0287). Optional: without it, those of the engine.
   * The number that can really be used goes, discounting those the protocol spends. With one too many,
   * a large query is rejected by the source instead of being warned about before. Only with parameter
   * placeholders.
   */
  readonly maxParameters?: number;
  /**
   * How the source groups an author's query wrapped in another (ADR 0226). Optional: a dialect that
   * does not declare it does not group at the source, and a result that passes the row cap cannot be
   * summarized. Declaring it promises that the source accepts that query as a subquery, with
   * `order by` and `with` included; that without a final `order by` (and without `limit`, `offset`,
   * `fetch`, `top` or `distinct on`) it delivers the same rows; that `exactText` compares letter by
   * letter; and that it has `replace`, window functions and `union all` without `from`.
   */
  readonly grouping?: SourceGrouping;
  /**
   * How the source writes the operations of a formula (ADR 0228, point 9). Optional: without it,
   * formulas are calculated over the copy or on the server. It asks for `grouping`.
   */
  readonly formulas?: SourceFormulas;
  /**
   * Up to where the source holds an exact number (ADR 0266). Optional: without it, it holds whatever
   * is needed. With it, a calculation of a formula that does not fit makes the query fail, it never
   * gives another figure: if it declares `formulas`, `fits`, `multiply` and `short_float` have to be
   * there too.
   */
  readonly exactNumbers?: ExactNumbers;
  /**
   * How many `SELECT` the source admits one inside another, not counting the outer one (ADR 0266).
   * Optional: without it, as many as needed. With it, a formula that asks for more
   * (`formula_not_in_source`) or a summarizing query that passes them (`too_nested`, counted whole) is not
   * sent.
   */
  readonly nestedSelects?: number;
  /**
   * The type of a column that holds each value of a formula (ADR 0270). Only if the `once` template writes
   * it, with `{3}`: there are sources that do not know how to name a value without saying of which type it
   * is.
   */
  readonly valueTypes?: ValueTypes;
  /**
   * How a text goes written in a query that a person is going to read and keep (ADR 0392). Optional:
   * without it, between plain quotes and compared with `grouping.exactText`, if there is one.
   */
  readonly writtenText?: WrittenText;
}

export interface WrittenText {
  /** What goes stuck before the opening quote so that it admits any letter. */
  readonly prefix?: "N";
  /**
   * The source takes two texts as equal only if they are the same letter by letter, capitals, accents
   * and spaces included: a condition over a text does not need `exactText` to keep the same rows.
   */
  readonly exact?: true;
}

/** What a value of a formula can be of. `integer` is a `whole`: the other integers go in `decimal`. */
export const FORMULA_VALUE_TYPES = [
  "integer",
  "decimal",
  "float",
  "boolean",
  "text",
  "date",
  "datetime",
] as const;
export type FormulaValueType = (typeof FORMULA_VALUE_TYPES)[number];
export type ValueTypes = Readonly<Record<FormulaValueType, string>>;

export interface ExactNumbers {
  /** How many integer digits. */
  readonly whole: number;
  readonly decimals: number;
}

export interface SourceGrouping {
  /**
   * The expression that gives the text of a value, compared letter by letter: without merging
   * capitals, accents or spaces. `{x}` is the column, and can go more than once. It has to give the
   * same text the connector delivers for that value, and null for a null. With it one groups,
   * filters by text and applies row permissions, so one that merged two different texts would show
   * extra rows.
   */
  readonly exactText: string;
  /**
   * The expression that gives an exact number as it is, and null for a `NaN` or an infinity (ADR 0479). `{x}` is
   * the column. Optional: without it the number is subtracted from itself, which any source knows how to do and
   * is paid in each row.
   */
  readonly finiteNumber?: string;
  /**
   * The source counts distinct values by ordering all the rows of each group (ADR 0479). Then the engine groups
   * first by the value and counts after, where that is less work.
   */
  readonly ordersToCountDistinct?: true;
  /**
   * The source copies the calculation of a column into each place that names it, and runs it in all of them (ADR
   * 0479). The `barrier` of its formulas avoids it without storing the rows, and it is put where it hides nothing
   * from the source: when every row that is left by the dates has to be read anyway. It asks for `formulas`.
   */
  readonly repeatsExpressions?: true;
  /**
   * Any of the values of a group, of any type the engine reads. Whoever declares it has its repeated keys looked for
   * by grouping and not with a window function (ADR 0482): it is for a source that, with a window, does not share the
   * query among its processors.
   */
  readonly anyInGroup?: string;
  /**
   * The source does not know how to write an approximate number (`float`) as the connector delivers
   * it: its text rounds it. Then the engine reads those columns as they are, to list them and
   * group, and does not sum, average, take the minimum or maximum or filter by value on them at the
   * source.
   */
  readonly textRoundsFloats?: boolean;
  /**
   * `ROW_NUMBER() OVER ()` over a subquery does not always follow its `order by` (MySQL, with a
   * union of tables). Then, if the query asks for an order, nothing that depends on it is delivered
   * at the source: not the first rows nor the groups without an order of their own.
   */
  readonly losesQueryOrder?: boolean;
  /**
   * Filtering a subquery from outside also loses its `order by` (MariaDB). Then, if the query asks for
   * an order, the row permissions of the first read are applied by the app and not by the source. It
   * asks for `losesQueryOrder`.
   */
  readonly filteringLosesOrder?: boolean;

  // ── What a source does differently from the rest (ADR 0288). Without them, it does the usual. ──

  /**
   * Inside another query the source does not accept `with`, a final `option (…)` or an `order by` that
   * does not cut rows. The engine moves the `with` up, moves the `option` down and removes the order
   * or adds `offset 0 rows` to it. It asks for placeholders with a number or a name: with `?`, moving
   * the text would change which value goes to each one.
   */
  readonly plainSubqueries?: true;
  /**
   * On comparing, the source merges different texts even if `exactText` says how to compare them (it
   * ignores trailing spaces). An expression of `{x}`, the already exact text, which is equal only for
   * equal texts, and null for a null. They are compared with it, and also grouped by it.
   */
  readonly distinctText?: string;
  /**
   * The same for bytes, if the source ignores trailing zeros. Test it by grouping many unordered
   * rows: if the source believes it respects the byte order, it splits the groups.
   */
  readonly distinctBinary?: string;
  /**
   * The source holds nothing the connector delivers as null (`NaN`, infinities, dates outside years
   * 0001 to 9999), and everything it delivers as a number is compared with a number. Then those
   * columns are read as they are.
   */
  readonly plainValues?: true;
  /**
   * There are date and time columns whose fraction of a second the source compares with a precision
   * other than the one it delivers. Then no filtering is done at the source by a time with a fraction
   * of a second.
   */
  readonly roundsClock?: true;
  /**
   * What goes in the `order by` of `ROW_NUMBER() OVER (…)` if the source demands one and none is asked
   * for.
   */
  readonly rowNumberOrder?: string;
  /** The function that counts without overflowing, if `COUNT` overflows. */
  readonly countFunction?: string;
  /** The type integers are summed in, if the source sums in the column's and overflows. */
  readonly integerTotals?: string;
}

/**
 * The operations of a formula that each source writes its own way, and how many slots each one has.
 * The rest (`+ - *`, comparing, `CASE WHEN`, `COALESCE`, `IN`, `AND`, `OR`, `NOT`, `IS NULL`,
 * `ABS`, `TRIM(BOTH … FROM …)`) is written the same in all.
 *
 * Every operation gives empty if an argument is missing, and with the same data gives the same as
 * the server's calculation (`@mixto/core/formula`): conformance tests it, with random formulas.
 */
export const FORMULA_OPERATIONS = {
  // ── Mandatory ──
  /** An integer or a decimal, to an exact number that loses neither digits nor decimals. */
  exact: 1,
  /** Any number, to an approximate one of double precision. */
  float: 1,
  /**
   * An approximate one, to the exact one of its 15 digits. A tie goes to the even digit. If the
   * source has a cap (`exactNumbers`), a very small one is cut at the last decimal, moving it away
   * from zero.
   */
  fifteen: 1,
  /** A text that arrives as a parameter, with its type. */
  text: 1,
  /** Two approximates; empty if the divisor is zero. */
  divide: 2,
  /**
   * `{1}` calculated with `{0}` placed only once, as column `v` of table `{2}`. The source cannot copy
   * `{0}` inside again: nested, it would copy it without end. It may also write `{3}`, the type of `{0}`
   * (`valueTypes`).
   */
  once: 3,
  /**
   * Query `{0}` in such a way that nothing outside is calculated over the rows its `WHERE` leaves
   * out: an error of a formula would give away a row that whoever asks cannot see.
   */
  barrier: 1,

  // ── The limits of the source (`exactNumbers`). Without them they are not needed. ──
  /** The same exact number if it fits; if not, the query fails. */
  fits: 1,
  /**
   * The product of two exact ones. It fails if between the two they have more decimals than fit.
   */
  multiply: 2,
  /**
   * An approximate one, to the approximate one written with those 15 digits. They are compared with
   * it: the exact one of a very small one does not fit.
   */
  short_float: 1,

  /**
   * A logical column, just as a comparison comes out. Only if in the source they are not the same.
   * The result may arrive as 1 and 0.
   */
  condition: 1,
  /**
   * A condition, to the logical value that can be delivered, stored and compared: true, false or empty.
   * Only if in the source a condition is not a value (ADR 0291). It asks for `condition`, which is the
   * way back.
   */
  flag: 1,

  // ── Number. The ones here are exact; `{1}` of `round` is a written integer, with a sign. ──
  /** The half moves away from zero. */
  round: 2,
  floor: 1,
  ceiling: 1,
  /** Without its decimals. */
  truncate: 1,
  /**
   * An exact one without decimals and of no more than a thousand million, to the integer the ones
   * below ask for.
   */
  whole: 1,

  // ── Text. It is counted in letters (code points) and compared letter by letter. ──
  concat: 2,
  /** Without the spaces on both sides, and only spaces. Without it, `TRIM(BOTH ' ' FROM {0})`. */
  trim: 1,
  length: 1,
  /** `{1}` is zero or more. */
  left: 2,
  right: 2,
  /** From letter `{1}`, which is 1 or more, `{2}` letters. */
  mid: 3,
  upper: 1,
  lower: 1,
  contains: 2,
  starts_with: 2,
  /** `{1}` is never a text without letters. */
  replace: 3,
  /**
   * A text that cannot be given: the whole query fails. `{0}` is its length. It has to fail on
   * calculating the row, and not on preparing the query.
   */
  too_long: 1,

  // ── Date. `{0}` is a date, except where it says otherwise. ──
  /** The clock time of an instant in zone `{1}`, a text. Empty outside 0001 to 9999. */
  instant_clock: 2,
  /** The day of a clock time. */
  clock_date: 1,
  /** The hour, from 0 to 23, of a clock time. */
  clock_hour: 1,
  year: 1,
  quarter: 1,
  month: 1,
  day: 1,
  /**
   * From 1 to 7. `{1}` is by how many days to shift: 0 if the week starts on Monday, 1 if it starts
   * on Sunday.
   */
  weekday: 2,
  /**
   * Year, month and day, exact. Empty if they are not integers or that date does not exist between
   * 0001 and 9999.
   */
  make_date: 3,
  /** `{1}`, the same as in `weekday`. Empty if it falls before year 0001. */
  week_start: 2,
  month_start: 1,
  quarter_start: 1,
  year_start: 1,
  /** `{1}` is a `whole` of up to four million, with a sign. Empty outside 0001 to 9999. */
  add_days: 2,
  /**
   * `{1}` is a `whole` of up to a hundred and twenty thousand, with a sign. A 31 is trimmed to the
   * end of the month. Empty outside years 0001 to 9999.
   */
  add_months: 2,
  /** From the first to the second: days, and beginnings of week, month, quarter and year. */
  diff_days: 2,
  /** `{2}`, the same as in `weekday`. */
  diff_weeks: 3,
  diff_months: 2,
  diff_quarters: 2,
  diff_years: 2,
} as const;
export type FormulaOperation = keyof typeof FORMULA_OPERATIONS;

/** The ones that are missing if the source says up to where it holds an exact number. */
const LIMITED_FORMULA_OPERATIONS = [
  "fits",
  "multiply",
  "short_float",
] as const satisfies readonly FormulaOperation[];

export const REQUIRED_FORMULA_OPERATIONS = [
  "exact",
  "float",
  "fifteen",
  "text",
  "divide",
  "once",
  "barrier",
] as const satisfies readonly FormulaOperation[];

/**
 * One template per operation, with its numbered slots: `"divide": "({0} / NULLIF({1}, 0))"`. A slot
 * can go more than once. The one that is missing is not calculated in this source.
 */
export type SourceFormulas = Readonly<
  Record<(typeof REQUIRED_FORMULA_OPERATIONS)[number], string>
> &
  Readonly<Partial<Record<FormulaOperation, string>>>;

// ── Resource ────────────────────────────────────────────────────────────────────────────

/** An extension the connector reads as text, and in which encodings it may come. */
export interface UploadTextDeclaration {
  /** One of the accepted extensions (`extensions`). */
  readonly extension: string;
  /**
   * The encodings it may come in, with their name of `TEXT_ENCODINGS`: at least one, without
   * repeating. They are the ones the connector knows how to read, not a wish list: the platform
   * accepts a file that is text in any of them.
   */
  readonly encodings: readonly TextEncoding[];
}

/** A person uploads the content (a file). */
export interface UploadDeclaration {
  /** The accepted extensions, without a dot and in lowercase. */
  readonly extensions: readonly string[];
  /**
   * Which of those extensions are text, and in which encodings. On completing an upload of one of
   * them, the platform checks that the beginning is text in one of those encodings, and if not it
   * rejects it (`not_text`) without calling the connector. An accepted extension that is not here
   * is not text (a workbook, which is a zip): the platform does not check whether it is text, and
   * what it brings is the connector's charge. It has no default value: `[]` says that none is text.
   */
  readonly text: readonly UploadTextDeclaration[];
}

export interface ResourceDeclaration {
  /** The fields that define what is read and how: a path, a separator, a sheet. */
  readonly fields: readonly ResourceField[];
  /**
   * A person uploads the content. Without this, the connector goes to fetch the content from its
   * source.
   */
  readonly upload?: UploadDeclaration;
}

// ── Manifest ─────────────────────────────────────────────────────────────────────────

interface ManifestBase {
  /** Version of the contract it was written for. */
  readonly contract: typeof CONNECTOR_CONTRACT_VERSION;
  /** Stable name of the connector. It stays stored in each connection: it is not changed. */
  readonly id: string;
  /** Version of the connector, with three numbers: `1.4.0`. */
  readonly version: string;
  readonly name: LocalizedText;
  readonly description?: LocalizedText;
  /**
   * An SVG drawing, as text. The interface shows it only as an image, never inserts it as part of
   * the page, so whatever it brings inside does not run.
   *
   * With `currentColor` it is only a shape, and the theme paints it. With its own colors, they are
   * kept, and they have to be visible on a light and on a dark background (ADR 0294).
   */
  readonly icon?: string;
  readonly settingsVersion: number;
  readonly config: { readonly fields: readonly ConnectorField[] };
  readonly capabilities: readonly Capability[];
  readonly requirements: readonly Requirement[];
  /**
   * The connector does not read or query with a credential that can write, nor with one it could
   * not check (ADR 0286). Optional. It is declared by one that has no other way of guaranteeing
   * that nothing is written. With it, a connection test that does not end in `not_detected` says
   * that with that credential nothing will be queried. It does not go together with
   * `read_only_session`, which promises the opposite: querying without writing even if the
   * credential can.
   */
  readonly requiresReadOnlyCredential?: true;
}

export interface SqlManifest extends ManifestBase {
  readonly family: "sql";
  readonly dialect: SqlDialect;
}

export interface RowsManifest extends ManifestBase {
  readonly family: "tabular" | "api";
  readonly resource: ResourceDeclaration;
}

export type ConnectorManifest = SqlManifest | RowsManifest;

/** The already validated connection data, with the type of each field. */
export type ConfigOf<M extends ConnectorManifest> = FieldValuesOf<M["config"]["fields"]>;

/** The already validated options of a resource, with the type of each field. */
export type ResourceOptionsOf<M extends ConnectorManifest> = M extends {
  readonly resource: { readonly fields: infer F extends readonly ConnectorField[] };
}
  ? FieldValuesOf<F>
  : Record<string, never>;

// ── The schema ─────────────────────────────────────────────────────────────────────────

const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const MAX_ICON_LENGTH = 32_000;

const manifestBase = {
  contract: z.literal(CONNECTOR_CONTRACT_VERSION),
  id: z.string().max(40).regex(ID),
  version: z.string().regex(VERSION),
  name: localizedTextSchema,
  description: localizedTextSchema.optional(),
  icon: z
    .string()
    .max(MAX_ICON_LENGTH)
    .regex(/^<svg[\s>]/)
    .optional(),
  settingsVersion: z.int().min(1).max(1000),
  config: z.strictObject({ fields: fieldListSchema }),
  capabilities: z.array(z.enum(CAPABILITIES)).max(CAPABILITIES.length),
  requirements: z.array(z.enum(REQUIREMENTS)).max(REQUIREMENTS.length),
  requiresReadOnlyCredential: z.literal(true).optional(),
};

/**
 * The name of a type in the source: from one to five words and, if wanted, its size in parentheses
 * (`bigint`, `double precision`, `numeric(38, 9)`). It goes written in the query, so it admits
 * nothing else: no quotes, no signs, no comments.
 */
const SOURCE_TYPE_NAME =
  /^[A-Za-z][A-Za-z0-9_]*(?: [A-Za-z][A-Za-z0-9_]*){0,4}(?:\(\d{1,4}(?:, ?\d{1,4})?\))?$/;
const sourceTypeNameSchema = z.string().max(60).regex(SOURCE_TYPE_NAME);

/** That of a column, which can also say how its letters are compared (`… collate …`). */
const storedTypeSchema = z
  .string()
  .max(120)
  .regex(/^[A-Za-z][A-Za-z0-9_]*(?:\(\d{1,4}(?:, ?\d{1,4})?\))?(?: [A-Za-z][A-Za-z0-9_]*){0,8}$/);

/** An expression with `{x}`, with nothing that opens another statement or a comment. */
const EXACT_TEXT_TEMPLATE = /^(?!.*(?:;|--|\/\*)).*\{x\}.*$/;
const exactTemplateSchema = z
  .string()
  .max(200)
  .regex(EXACT_TEXT_TEMPLATE, { error: "must use {x} and hold a single expression" });

/** A formula template: all its slots, none extra, and a single expression. */
const formulaTemplate = (slots: number, optional = 0) =>
  z
    .string()
    .max(2000)
    .refine(
      (text) => {
        if (/;|--|\/\*/.test(text)) return false;
        // What goes between quotes is text of the source: it may carry braces, but not a slot.
        const quoted = /'[^']*'/g;
        if ((text.match(quoted) ?? []).some((words) => /\{\d\}/.test(words))) return false;
        const code = text.replaceAll(quoted, "''");
        const used = new Set([...code.matchAll(/\{([^}]*)\}/g)].map((match) => match[1]));
        return (
          Array.from({ length: slots }, (_, slot) => String(slot)).every((slot) =>
            used.has(slot),
          ) && [...used].every((slot) => /^\d$/.test(slot ?? "") && Number(slot) < slots + optional)
        );
      },
      { error: "must use each of its slots and hold a single expression" },
    );
const formulasSchema = z.strictObject(
  Object.fromEntries(
    Object.entries(FORMULA_OPERATIONS).map(([operation, slots]) => {
      const required = REQUIRED_FORMULA_OPERATIONS.some((name) => name === operation);
      const template = formulaTemplate(slots, operation === "once" ? 1 : 0);
      return [operation, required ? template : template.optional()];
    }),
  ),
) as unknown as z.ZodType<SourceFormulas>;

const dialectSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
  identifierQuote: z.enum(IDENTIFIER_QUOTES),
  identifierEscape: z.enum(IDENTIFIER_ESCAPES),
  stringEscape: z.enum(STRING_ESCAPES),
  statementSeparator: z.enum(STATEMENT_SEPARATORS),
  parameters: z.discriminatedUnion("style", [
    z.strictObject({ style: z.literal("numbered"), prefix: z.string().regex(/^[$:@]$/) }),
    z.strictObject({ style: z.literal("positional") }),
    z.strictObject({ style: z.literal("named"), prefix: z.string().regex(/^[$:@]$/) }),
    z.strictObject({ style: z.literal("inline") }),
  ]),
  parameterTypes: z
    .strictObject({
      integer: sourceTypeNameSchema.optional(),
      decimal: sourceTypeNameSchema.optional(),
      float: sourceTypeNameSchema.optional(),
      boolean: sourceTypeNameSchema.optional(),
      date: sourceTypeNameSchema.optional(),
      datetime: sourceTypeNameSchema.optional(),
      instant: sourceTypeNameSchema.optional(),
      time: sourceTypeNameSchema.optional(),
    })
    .optional(),
  rowLimit: z.enum(ROW_LIMIT_STYLES),
  maxParameters: z.int().min(1).max(1_000_000).optional(),
  grouping: z
    .strictObject({
      exactText: exactTemplateSchema,
      finiteNumber: exactTemplateSchema.optional(),
      ordersToCountDistinct: z.literal(true).optional(),
      repeatsExpressions: z.literal(true).optional(),
      anyInGroup: exactTemplateSchema.optional(),
      textRoundsFloats: z.boolean().optional(),
      losesQueryOrder: z.boolean().optional(),
      filteringLosesOrder: z.boolean().optional(),
      plainSubqueries: z.literal(true).optional(),
      distinctText: exactTemplateSchema.optional(),
      distinctBinary: exactTemplateSchema.optional(),
      plainValues: z.literal(true).optional(),
      roundsClock: z.literal(true).optional(),
      rowNumberOrder: z
        .string()
        .max(60)
        .regex(/^(?!.*(?:;|--|\/\*)).+$/)
        .optional(),
      countFunction: z
        .string()
        .regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/)
        .optional(),
      integerTotals: sourceTypeNameSchema.optional(),
    })
    .optional(),
  formulas: formulasSchema.optional(),
  exactNumbers: z
    .strictObject({ whole: z.int().min(1).max(1000), decimals: z.int().min(0).max(1000) })
    .optional(),
  nestedSelects: z.int().min(1).max(10_000).optional(),
  valueTypes: z
    .strictObject({
      integer: storedTypeSchema,
      decimal: storedTypeSchema,
      float: storedTypeSchema,
      boolean: storedTypeSchema,
      text: storedTypeSchema,
      date: storedTypeSchema,
      datetime: storedTypeSchema,
    })
    .optional(),
  writtenText: z
    .strictObject({ prefix: z.literal("N").optional(), exact: z.literal(true).optional() })
    .optional(),
});

const EXTENSION = /^[a-z0-9]{1,10}$/;
const MAX_UPLOAD_EXTENSIONS = 20;

/** The message of a missing piece of data, so that it says what has to be written. */
const missing = (what: string) => (issue: { readonly input: unknown }) =>
  issue.input === undefined ? `missing: ${what}` : undefined;

const uploadTextSchema = z.strictObject({
  extension: z.string().regex(EXTENSION),
  // That each one is of `TEXT_ENCODINGS` is checked by `coherenceProblems`, with a message that
  // says which to write.
  encodings: z
    .array(z.string().max(40), {
      error: missing("the encodings this text extension can come in (see TEXT_ENCODINGS)"),
    })
    .min(1, { error: "a text extension needs at least one encoding (see TEXT_ENCODINGS)" })
    .max(TEXT_ENCODINGS.length),
});

const resourceSchema = z.strictObject({
  fields: fieldListSchema,
  upload: z
    .strictObject({
      extensions: z.array(z.string().regex(EXTENSION)).min(1).max(MAX_UPLOAD_EXTENSIONS),
      text: z
        .array(uploadTextSchema, {
          error: missing("which extensions are text, and in which encodings ([] if none is)"),
        })
        .max(MAX_UPLOAD_EXTENSIONS),
    })
    .optional(),
});

export const manifestSchema = z.discriminatedUnion("family", [
  z.strictObject({ ...manifestBase, family: z.literal("sql"), dialect: dialectSchema }),
  z.strictObject({
    ...manifestBase,
    family: z.enum(["tabular", "api"]),
    resource: resourceSchema,
  }),
]);

function hasRepeats(items: readonly string[]): boolean {
  return new Set(items).size !== items.length;
}

/** What the schema does not see: rules between parts of the manifest. */
function coherenceProblems(manifest: ConnectorManifest): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  const add = (path: string, problem: string) => problems.push({ path, problem });
  if (hasRepeats(manifest.capabilities)) add("capabilities", "repeats a capability");
  if (hasRepeats(manifest.requirements)) add("requirements", "repeats a requirement");
  for (const problem of fieldListProblems(manifest.config.fields)) add("config.fields", problem);
  if (manifest.requiresReadOnlyCredential && manifest.capabilities.includes("read_only_session")) {
    add(
      "requiresReadOnlyCredential",
      "read_only_session already refuses to write with any credential: declare only one",
    );
  }
  if (manifest.family === "sql") {
    const {
      parameters,
      parameterTypes,
      maxParameters,
      grouping,
      formulas,
      exactNumbers,
      valueTypes,
    } = manifest.dialect;
    if (parameters.style === "inline" && parameterTypes !== undefined) {
      add("dialect.parameterTypes", "only applies to a dialect with parameter markers");
    }
    if (parameters.style === "inline" && maxParameters !== undefined) {
      add("dialect.maxParameters", "only applies to a dialect with parameter markers");
    }
    if (parameters.style === "inline" && grouping !== undefined) {
      add("dialect.grouping", "only applies to a dialect with parameter markers");
    }
    if (grouping?.filteringLosesOrder === true && grouping.losesQueryOrder !== true) {
      add("dialect.grouping", "filteringLosesOrder needs losesQueryOrder");
    }
    if (grouping?.plainSubqueries === true && parameters.style === "positional") {
      add("dialect.grouping", "plainSubqueries needs numbered or named parameter markers");
    }
    if (formulas?.flag !== undefined && formulas.condition === undefined) {
      add("dialect.formulas", "flag needs condition, its way back");
    }
    if (formulas !== undefined && grouping === undefined) {
      add("dialect.formulas", "needs grouping: a formula compares text letter by letter");
    }
    const writesType = formulas?.once.includes("{3}") === true;
    if (writesType && valueTypes === undefined) {
      add("dialect.valueTypes", "missing: formulas.once writes the type of a value ({3})");
    }
    if (!writesType && valueTypes !== undefined) {
      add("dialect.valueTypes", "only applies if formulas.once writes the type of a value ({3})");
    }
    if (formulas !== undefined && exactNumbers !== undefined) {
      for (const operation of LIMITED_FORMULA_OPERATIONS) {
        if (formulas[operation] !== undefined) continue;
        add(`dialect.formulas.${operation}`, "missing: exactNumbers says the source has a limit");
      }
    }
    return problems;
  }
  for (const capability of manifest.capabilities) {
    if (SQL_ONLY_CAPABILITIES.includes(capability)) {
      add("capabilities", `"${capability}" only applies to the sql family`);
    }
  }
  for (const problem of fieldListProblems(manifest.resource.fields))
    add("resource.fields", problem);
  // The schema accepts any field; that there are no secrets here is a manifest rule.
  const resourceFields: readonly ConnectorField[] = manifest.resource.fields;
  for (const field of resourceFields) {
    if (field.kind === "secret") {
      add("resource.fields", `"${field.key}" is a secret: secrets go in the connection`);
    }
    if (field.kind === "select" && field.options.some((option) => option.unencrypted)) {
      add("resource.fields", `"${field.key}" says how to encrypt: that goes in the connection`);
    }
    if (field.kind === "text" && field.format !== undefined) {
      add("resource.fields", `"${field.key}" is an address: addresses go in the connection`);
    }
  }
  const { upload } = manifest.resource;
  if (upload !== undefined) {
    if (hasRepeats(upload.extensions)) add("resource.upload.extensions", "repeats an extension");
    for (const problem of uploadTextProblems(upload)) problems.push(problem);
  }
  return problems;
}

/** What does not make sense in the declaration of which extensions are text. */
function uploadTextProblems(upload: UploadDeclaration): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  const add = (path: string, problem: string) => problems.push({ path, problem });
  const seen = new Set<string>();
  upload.text.forEach((entry, index) => {
    const at = `resource.upload.text.${index}`;
    if (!upload.extensions.includes(entry.extension)) {
      add(`${at}.extension`, `"${entry.extension}" is not one of resource.upload.extensions`);
    }
    if (seen.has(entry.extension)) {
      add(`${at}.extension`, `"${entry.extension}" is declared as text more than once`);
    }
    seen.add(entry.extension);
    // The schema only checked that they are texts: here it is looked at that the platform knows
    // them.
    const encodings: readonly string[] = entry.encodings;
    encodings.forEach((name, position) => {
      if (!isTextEncoding(name)) add(`${at}.encodings.${position}`, unknownEncodingProblem(name));
    });
    if (hasRepeats(encodings)) add(`${at}.encodings`, "repeats an encoding");
  });
  return problems;
}

export interface ManifestProblem {
  /** Where the problem is, like `config.fields.0.key`. */
  readonly path: string;
  readonly problem: string;
}

/** Removes the keys without value: an optional field that does not come does not exist. */
function withoutUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutUndefined);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (inner !== undefined) out[key] = withoutUndefined(inner);
  }
  return out;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

/**
 * Checks a manifest and returns a copy no one can change. It throws an error that names each
 * problem and where it is.
 */
export function parseManifest(input: unknown): ConnectorManifest {
  const result = manifestSchema.safeParse(input);
  let manifest: ConnectorManifest | undefined;
  let problems: ManifestProblem[];
  if (result.success) {
    // The schema already checked the shape. The copy comes out plain and without empty keys.
    manifest = withoutUndefined(result.data) as ConnectorManifest;
    problems = coherenceProblems(manifest);
  } else {
    problems = result.error.issues.map((issue) => ({
      path: issue.path.join("."),
      problem: issue.message,
    }));
  }
  if (manifest === undefined || problems.length > 0) {
    const lines = problems.map((p) => `  - ${p.path === "" ? "(manifest)" : p.path}: ${p.problem}`);
    throw new AppError("validation_failed", `Invalid connector manifest:\n${lines.join("\n")}`, {
      details: { reason: "invalid_manifest", problems },
    });
  }
  return deepFreeze(manifest);
}

// ── Helpers ─────────────────────────────────────────────────────────────────────────────

/** What the connector demands and the installation does not offer. Empty if it can be used. */
export function missingRequirements(
  manifest: ConnectorManifest,
  offered: readonly Requirement[],
): Requirement[] {
  return manifest.requirements.filter((requirement) => !offered.includes(requirement));
}

/** A name with control characters is not a name: it is not quoted, it is rejected. */
function assertName(name: string): void {
  if (name.length === 0 || name.length > 1000 || hasControlCharacters(name)) {
    throw new AppError("validation_failed", "An identifier must be 1 to 1000 visible characters", {
      details: { reason: "invalid_identifier" },
    });
  }
}

/** The quote that opens and the one that closes a name, in each style. */
const QUOTE_MARKS = {
  double_quote: ['"', '"'],
  backtick: ["`", "`"],
  bracket: ["[", "]"],
} as const satisfies Record<IdentifierQuote, readonly [string, string]>;

/**
 * Quotes a name of the source (table, column) as the dialect asks. What the name brings inside
 * stays enclosed: it never closes the quotes.
 */
export function quoteIdentifier(dialect: SqlDialect, name: string): string {
  assertName(name);
  const [open, close] = QUOTE_MARKS[dialect.identifierQuote];
  switch (dialect.identifierEscape) {
    case "doubled":
      return `${open}${name.replaceAll(close, close + close)}${close}`;
    case "backslash":
      // First the backslash: if not, the one put before the quote would be escaped again.
      return `${open}${name.replaceAll("\\", "\\\\").replaceAll(close, `\\${close}`)}${close}`;
  }
}

/** The full name of a catalog resource, quoted segment by segment. */
export function qualifiedName(dialect: SqlDialect, path: readonly string[]): string {
  if (path.length === 0) {
    throw new AppError("validation_failed", "A resource path needs at least one segment", {
      details: { reason: "invalid_identifier" },
    });
  }
  return path.map((segment) => quoteIdentifier(dialect, segment)).join(".");
}

const PARAM_NAME = /^[a-z][a-z0-9_]{0,62}$/;

export function isParamName(value: unknown): value is string {
  return typeof value === "string" && PARAM_NAME.test(value);
}

/** What the placeholder needs to know of its parameter. Every `QueryParam` brings it. */
export interface PlaceholderParam {
  /** Name set by the engine (`p1`, `p2`). */
  readonly name: string;
  /** Its common type. */
  readonly type: string;
  /** Its value: in a `datetime`, it says whether it is an instant or a clock time. */
  readonly value: unknown;
}

/**
 * Under which type name the placeholder of a parameter is looked up, or `undefined` if it goes
 * without type: text, and what is not a parameter type. A null `datetime` does not say which of the
 * two it is: it goes as a clock time.
 */
export function parameterTypeKey(type: string, value: unknown): ParameterTypeKey | undefined {
  if (type === "datetime") {
    return typeof value === "string" && isInstant(value) ? "instant" : "datetime";
  }
  return PARAMETER_TYPE_KEYS.find((key) => key === type && key !== "instant");
}

/** The bare placeholder, in the dialect style. */
function bareMarker(parameters: ParameterStyle, position: number, name: string): string {
  switch (parameters.style) {
    case "numbered":
      return `${parameters.prefix}${position}`;
    case "positional":
      return "?";
    case "named":
      return `${parameters.prefix}${name}`;
    case "inline":
      throw new AppError("internal", "This dialect has no placeholders: values are written inline");
  }
}

/**
 * The placeholder that goes in the query text for parameter number `position` (from 1). If the
 * dialect declares the name of its type in the source (`parameterTypes`), it goes with it, in the
 * standard form: `CAST($1 AS bigint)`. With the `inline` style there are no placeholders: the value
 * is written by `literal`.
 *
 * `typed: false` asks for the bare placeholder even if the dialect declares the type. It is for a
 * value that always goes next to a column that gives it a type: each element of a list
 * (`id in ({{ids}})`).
 */
export function placeholder(
  dialect: SqlDialect,
  position: number,
  param: PlaceholderParam,
  options: { readonly typed?: boolean } = {},
): string {
  if (!Number.isSafeInteger(position) || position < 1 || !isParamName(param.name)) {
    throw new AppError("internal", "A query parameter needs a position from 1 and a plain name");
  }
  const marker = bareMarker(dialect.parameters, position, param.name);
  if (options.typed === false) return marker;
  const key = parameterTypeKey(param.type, param.value);
  const sourceType = key === undefined ? undefined : dialect.parameterTypes?.[key];
  if (sourceType === undefined) return marker;
  // The manifest schema already checked it. A dialect built by hand did not go through there.
  if (!SOURCE_TYPE_NAME.test(sourceType)) {
    throw new AppError("internal", "The dialect declares a parameter type that is not a type name");
  }
  return `CAST(${marker} AS ${sourceType})`;
}

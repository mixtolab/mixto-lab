/**
 * What the page editor receives from the server (F2 task 21, ADR 0236): the installed widget types,
 * and the published datasets and models the person can use. Plain data: they cross to the browser.
 */
import type {
  DatasetColumn,
  DatasetColumnFormat,
  DatasetColumnRole,
  DatasetColumnType,
  FIELD_AGGREGATIONS,
  OwnColumn,
  PageFieldRole,
  PageVariableType,
} from "@mixto/core";
import type { FormulaNode } from "@mixto/core/formula";
import type {
  AskedOption,
  PanelConditionValue,
  PanelControl,
  PanelFilled,
  PanelValueControl,
  StartDeclaration,
} from "@mixto/widgets";

export interface LocalizedName {
  readonly es: string;
  readonly en: string;
}

export interface EditorSlot {
  readonly name: string;
  readonly label: LocalizedName;
  readonly min: number;
  readonly max: number;
  readonly roles: readonly PageFieldRole[];
  readonly types: readonly DatasetColumnType[];
  /** Its type draws what its figures are compared with. */
  readonly compares?: true;
  /** Its fields are goals of those of another slot (ADR 0324). */
  readonly goalOf?: { readonly slot: string } | undefined;
  /** What goes by place with its fields (ADR 0388); absent, nothing does. */
  readonly alongside?: EditorAlongside;
  /** What goes in it is told apart by its name: it is proposed before a date. */
  readonly named?: true | undefined;
  /** It may be missing, but a new widget starts with it. */
  readonly proposed?: true | undefined;
}

export interface EditorAlongside {
  /** The slots that bring one field for each of these, in the same order. */
  readonly slots: readonly string[];
  readonly options: readonly EditorPlaceOption[];
  /** The options that name one of these fields by its place (`views.*.column`). */
  readonly places: readonly string[];
}

/** An option that is a list with one value for each field of a slot. */
export interface EditorPlaceOption {
  readonly option: string;
  /** What one that says nothing is worth; absent, each one has to say something. */
  readonly empty?: unknown;
}

export interface EditorBox {
  readonly w: number;
  readonly h: number;
}

/** An additional shape with a date axis and values: what a sparkline draws. */
export interface EditorTrend {
  /** The shape name in `data.extra`. */
  readonly extra: string;
  /** Its date axis slot and that of the values. */
  readonly axis: string;
  readonly values: string;
  /** The main slot whose measures are followed over time, and how many fit in the other. */
  readonly source: string;
  readonly max: number;
}

/** An additional shape of measures only: the total shown under its columns. */
export interface EditorTotals {
  readonly extra: string;
  readonly values: string;
  /** The main slot whose measures are totaled, and how many fit. */
  readonly source: string;
  readonly max: number;
}

/** An option the type asks to be asked on adding it, with the names it gives it (ADR 0264). */
export type EditorAsked = AskedOption & {
  readonly label: LocalizedName;
  /** The name of each value of a closed list; empty in a yes or no. */
  readonly valueLabels: Readonly<Record<string, LocalizedName>>;
};

/** It holds while the option beside it has one of these values. */
export interface EditorCondition {
  readonly option: string;
  readonly is: readonly PanelConditionValue[];
  /** It holds with any other value. */
  readonly not?: boolean | undefined;
  /** It also holds while the widget is compared with another period. */
  readonly orCompared?: boolean | undefined;
  /** It also holds for a column of numbers, or for one that is not. */
  readonly orOf?: "numbers" | "names" | undefined;
  /** It also holds with the slots of the widget filled in one of these ways. */
  readonly orFilled?: PanelFilled | undefined;
  /** Another one that is enough when this one does not hold. */
  readonly or?: Omit<EditorCondition, "or"> | undefined;
}

/** What an option of the panel is called, and the names of its values if it is a closed list. */
interface EditorPanelNames {
  readonly label: LocalizedName;
  readonly valueLabels: Readonly<Record<string, LocalizedName>>;
  /** It only does something while all of these hold. */
  readonly when: readonly EditorCondition[];
  /** And with the slots of the widget filled in one of these ways; absent, with any of them. */
  readonly filled?: PanelFilled | null;
  /** A color that, left on its own, is a gray: always, while this holds, or never (`null`). */
  readonly gray: EditorCondition | "always" | null;
  /** What a text left empty says it is worth; `null`, that the type decides it. */
  readonly empty: LocalizedName | null;
}

/** What an option asks of the field of the slot it is of, and of what the widget brings. */
interface EditorPanelAbout {
  /** It only says something of a number: all of it, or those of its values. */
  readonly ofNumbers?: true | readonly string[] | null;
  /** The values that draw an additional shape, by its name. */
  readonly needs?: Readonly<Record<string, string>>;
}

/** A value of each one of a list: a reference line, a band. */
export type EditorPanelField = EditorPanelNames &
  EditorPanelAbout & {
    readonly key: string;
    readonly control: PanelValueControl;
    /** The slot whose column it names a value of: a point of the axis. */
    readonly slot: string | null;
    /** It names one of the fields configured one by one, by its place. */
    readonly place: boolean;
    /** It names one of the fields of this slot alone, by its place. */
    readonly names?: string | null;
  };

/** An option in the panel of its type, with the control its schema asks for (ADR 0329). */
export type EditorPanelOption = EditorPanelNames &
  EditorPanelAbout & {
    readonly option: string;
    readonly control: PanelControl;
    /** Only in a list: what the button that adds one says, and the values of each one. */
    readonly add: LocalizedName | null;
    readonly fields: readonly EditorPanelField[];
    /** What of each one is in turn a list, by its key: the rules of a column. */
    readonly lists?: readonly EditorPanelOption[];
    /** It names one of the fields of this slot, by its place. */
    readonly names?: string | null;
    /** A text that may have several lines: its box keeps them. */
    readonly multiline?: boolean;
    /** A list whose order is seen: each one can be moved. */
    readonly ordered?: boolean;
    /** Each one is an area of the container, with widgets inside: there is always one. */
    readonly areas?: boolean;
  };

/** A slot whose fields are configured one by one: the lines of a chart, or its bars. */
export interface EditorSeries {
  readonly slot: string;
  readonly name: LocalizedName;
  readonly add: LocalizedName;
  readonly remove: LocalizedName;
  readonly options: readonly EditorPanelOption[];
  readonly paired: readonly string[];
  readonly places: readonly string[];
  /** The slots of the lists that go before: the places of this one go on from theirs. */
  readonly before: readonly string[];
  /** What names one of this list alone by its place, from 0. */
  readonly named?: readonly EditorNamed[];
}

/** An option that names one of the fields of a single slot by its place: `views.*.column`, `sortBy`. */
export interface EditorNamed {
  readonly path: string;
  /** Another field says it of itself: without the one it named it stays, and names none. */
  readonly own: boolean;
}

/** An additional shape an option asks for: the figures of the main one, by fewer dimensions. */
export interface EditorAsk {
  readonly extra: string;
  /** Its slots, which take what the main ones of the same name have. */
  readonly slots: readonly string[];
  /** The main slot each one takes from, if it is another; and whether it only takes figures. */
  readonly from?: Readonly<Record<string, string>>;
  readonly onlyFigures?: readonly string[];
  /** The ones that may go without fields: with nothing to take, the others are asked for anyway. */
  readonly optional?: readonly string[];
  /** It is asked for while all of these hold. */
  readonly when: readonly EditorCondition[];
  /** The calculations that the type works out by itself. */
  readonly unless: readonly string[];
}

export interface EditorPanel {
  readonly series: readonly EditorSeries[];
  readonly sections: readonly {
    readonly label: LocalizedName;
    readonly options: readonly EditorPanelOption[];
  }[];
  /** What only makes sense while comparing. */
  readonly compare: readonly EditorPanelOption[];
  /** The names of what is still changed in the code. */
  readonly code: readonly LocalizedName[];
  readonly asks?: readonly EditorAsk[];
}

/** The option with the areas of a container: what identifies each one and what it is called. */
export interface EditorNamedAreas {
  readonly option: string;
  readonly key: string;
  readonly label: string;
}

/** An installed widget type, with what is needed to add it to a page. */
export interface EditorWidgetType {
  readonly type: string;
  readonly version: number;
  readonly name: LocalizedName;
  readonly description: LocalizedName;
  readonly category: string;
  /** The drawing its manifest asks for. */
  readonly icon?: string;
  /** The fixed areas of a container, where other widgets go; `null` for what is not one. */
  readonly areas?: readonly string[] | null;
  /** A container whose areas are in an option, and whoever builds the page names them: the tabs. */
  readonly areasFrom?: EditorNamedAreas | null;
  /** `null`: the type carries no data. */
  readonly data: {
    readonly required: boolean;
    readonly slots: readonly EditorSlot[];
    /** It can ask a model: it asks for metrics and one result is enough (ADR 0246). */
    readonly model: boolean;
    /** It knows how to show the comparison with another period (ADR 0264). */
    readonly compare: boolean;
    /** How many periods before the one chosen it starts looking at (ADR 0457); without it, none. */
    readonly before?: number;
    /** The additional shape that draws how a measure is going over time, if it has one. */
    readonly trend: EditorTrend | null;
    /** The additional shape with the total of the measures, if it has one. */
    readonly totals: EditorTotals | null;
    /** The wholes the source is asked for when it is over a model, by their name (ADR 0403). */
    readonly wholes?: readonly string[];
    /** What is asked on choosing a comparison and on choosing a sparkline. */
    readonly asked: {
      readonly compare: readonly EditorAsked[];
      readonly trend: readonly EditorAsked[];
    };
  } | null;
  readonly sizes: Readonly<Record<"phone" | "tablet" | "desktop", EditorBox>>;
  /** The smallest that can be drawn in each layout. */
  readonly minSizes: Readonly<Record<"phone" | "tablet" | "desktop", EditorBox>>;
  /** The variable types a control writes on choosing; empty for the rest. */
  readonly writes: readonly PageVariableType[];
  /** What of it is configured on screen; `null` if so far only in the code. */
  readonly panel?: EditorPanel | null;
  /** Its events: what each one is called, whether it says which point was touched, and which field. */
  readonly events?: Readonly<
    Record<
      string,
      { readonly point: boolean; readonly fields?: boolean; readonly label?: LocalizedName }
    >
  >;
  /** The question it answers for whoever has chosen nothing yet (ADR 0369). */
  readonly starts?: StartDeclaration;
  /** A new one is compared from the start, if its data has a period to do it with (ADR 0424). */
  readonly startsCompared?: true;
  /** A control that returns variables to the page value (its `clear` event). */
  readonly clears?: boolean;
  /** The JSON schema of its options: to autocomplete and for their starting values. */
  readonly optionSchema: unknown;
}

export interface EditorParameter {
  readonly name: string;
  readonly type: "text" | "number" | "boolean" | "date" | "date_range" | "list" | "choice";
  readonly itemType: "text" | "number" | null;
  /** Without a default value: the page has to deliver it. */
  readonly needsValue: boolean;
  /** The dataset brings a value for when the page says no other. */
  readonly hasDefault: boolean;
  /** That value, so that the variable that feeds it can start with it. */
  readonly default?: unknown;
  /** The result column a period filters, when the dataset declares it (ADR 0176). */
  readonly column?: string;
  readonly label: string | null;
  /** The options of an options parameter; empty for the others. */
  readonly choices: readonly { readonly value: string; readonly label: string | null }[];
}

export interface EditorDataset {
  readonly id: string;
  readonly name: string;
  readonly columns: readonly {
    readonly name: string;
    readonly type: DatasetColumnType;
    readonly label: string | null;
    /** What the dataset declares about the column (ADR 0326); absent, nothing is declared. */
    readonly role?: DatasetColumnRole;
    readonly format?: DatasetColumnFormat | null;
    readonly decimals?: number | null;
    readonly unit?: string | null;
    readonly currency?: string | null;
    readonly dateUnit?: DatasetColumn["dateUnit"];
    /** It is calculated in each row with a formula (ADR 0520). */
    readonly calculated?: boolean;
    /** It is kept from everyone (ADR 0032): it is named, and nothing can be made with it. */
    readonly hidden?: boolean;
  }[];
  readonly parameters: readonly EditorParameter[];
  /** The connection it is read from; `null` if it reads from other datasets (ADR 0275). */
  readonly source?: EditorSource | null;
}

export interface EditorSource {
  readonly name: string;
  /** Its connector (`postgres`, `csv`). */
  readonly connector: string;
  /** What kind of source it is (`sql`, `tabular`, `api`); `null` if its connector is not installed. */
  readonly family: string | null;
}

export interface EditorModelLevel {
  readonly name: string;
  /** `null`: one of the usual ones (day, month), which is named in the person's language. */
  readonly label: string | null;
  readonly type: DatasetColumnType;
}

/** A column of one of the tables of a model. */
export interface EditorModelColumn {
  /** The table by its name in the model (`EditorModelTable.name`). */
  readonly table: string;
  readonly column: string;
}

/** How a metric is calculated, to say it to whoever chooses it. */
export type EditorCalculation =
  | {
      readonly kind: "aggregate";
      readonly agg: (typeof FIELD_AGGREGATIONS)[number] | "count_rows";
      readonly table: string;
      /** `null`: it counts the rows. */
      readonly column: string | null;
    }
  /** With its internal names: whoever shows it writes it with those people read. */
  | { readonly kind: "formula"; readonly formula: FormulaNode };

/** A metric or a cutoff of a published model. */
export interface EditorModelField {
  readonly name: string;
  readonly label: string;
  readonly description: string | null;
  readonly role: "measure" | "dimension";
  readonly type: DatasetColumnType;
  /** How often it can be cut; empty if it is not a date. */
  readonly levels: readonly EditorModelLevel[];
  /** The common date: it is always cut by a level. */
  readonly levelRequired: boolean;
  /** An amount in the currency of each row: it can be asked converted. */
  readonly money: boolean;
  /** Of a metric: what it is measured in, when it is known without asking for it. */
  readonly unit?: string | null;
  /**
   * Of a metric: the dimensions that filter it, each with the dataset columns it is for that metric.
   */
  readonly cuts?: Readonly<
    Record<string, readonly { readonly datasetId: string; readonly column: string }[]>
  >;
  /** Of a metric: how it is calculated. */
  readonly calculation?: EditorCalculation;
  /**
   * The columns it comes from: the one of a cut, the date of each table for the common date, and
   * those a metric adds up.
   */
  readonly columns?: readonly EditorModelColumn[];
  /** Of a metric: the tables whose rows it adds up. */
  readonly tables?: readonly string[];
  /** It is not of the model: a chart brings that column, and this is how it asks for it (ADR 0368). */
  readonly own?: OwnColumn;
  /** It is not of the model: this page declares it, for all its charts (ADR 0390). */
  readonly page?: true;
  /** One of its columns is kept from everyone: it is named, and nothing can be made with it. */
  readonly hidden?: boolean;
  /** Of a metric: it looks at the other period, so it only says something in a chart that compares. */
  readonly compares?: true;
  /** Of a metric: it is only of who is in some set, by itself or by those it is made of. */
  readonly within?: true;
}

/** A set of a model (ADR 0430): who is in the period and in the one it is compared with. */
export interface EditorModelSet {
  readonly name: string;
  readonly label: string;
  readonly description: string | null;
}

/** A table of a model: which dataset it is and what it is called there. */
export interface EditorModelTable {
  readonly name: string;
  /** `null`: it is called like its dataset. */
  readonly label: string | null;
  readonly description: string | null;
  readonly datasetId: string;
  /** The tables each of its rows reaches: what they have separates what this one measures. */
  readonly reaches?: readonly string[];
  /** Its date, the one the common date cuts by. */
  readonly date?: string | null;
  /** What its date is joined to: the day of a calendar is the day of each of its rows. */
  readonly sameDate?: readonly EditorModelColumn[];
  /** Each date has all its rows again: they are not added up over time. */
  readonly snapshot?: boolean;
  /** Those of its dataset; absent if the person does not see it. */
  readonly columns?: EditorDataset["columns"];
}

export interface EditorModel {
  readonly id: string;
  readonly name: string;
  readonly fields: readonly EditorModelField[];
  /** In which currencies amounts can be asked; empty if the model brings no rates. */
  readonly currencies: readonly string[];
  /** Its tables, in the order the model declares them. */
  readonly tables?: readonly EditorModelTable[];
  /** The columns that only join one table with another. */
  readonly joins?: readonly EditorModelColumn[];
  /** Its sets, in the order the model declares them. */
  readonly sets?: readonly EditorModelSet[];
}

/** A page document as a plain object: it may not be valid yet. */
export type DocumentObject = Record<string, unknown>;

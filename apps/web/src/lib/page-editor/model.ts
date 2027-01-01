/**
 * What the page editor receives from the server (F2 task 21, ADR 0236): the installed widget types,
 * and the published datasets and models the person can use. Plain data: they cross to the browser.
 */
import type {
  DatasetColumn,
  DatasetColumnFormat,
  DatasetColumnRole,
  DatasetColumnType,
  PageFieldRole,
  PageVariableType,
} from "@mixto/core";
import type {
  AskedOption,
  PanelConditionValue,
  PanelControl,
  PanelValueControl,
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
  /** Another one that is enough when this one does not hold. */
  readonly or?: Omit<EditorCondition, "or"> | undefined;
}

/** What an option of the panel is called, and the names of its values if it is a closed list. */
interface EditorPanelNames {
  readonly label: LocalizedName;
  readonly valueLabels: Readonly<Record<string, LocalizedName>>;
  /** It only does something while all of these hold. */
  readonly when: readonly EditorCondition[];
  /** A color that, left on its own, is a gray: always, while this holds, or never (`null`). */
  readonly gray: EditorCondition | "always" | null;
  /** What a text left empty says it is worth; `null`, that the type decides it. */
  readonly empty: LocalizedName | null;
}

/** A value of each one of a list: a reference line, a band. */
export type EditorPanelField = EditorPanelNames & {
  readonly key: string;
  readonly control: PanelValueControl;
  /** The slot whose column it names a value of: a point of the axis. */
  readonly slot: string | null;
  /** It names one of the fields configured one by one, by its place. */
  readonly place: boolean;
};

/** An option in the panel of its type, with the control its schema asks for (ADR 0329). */
export type EditorPanelOption = EditorPanelNames & {
  readonly option: string;
  readonly control: PanelControl;
  /** Only in a list: what the button that adds one says, and the values of each one. */
  readonly add: LocalizedName | null;
  readonly fields: readonly EditorPanelField[];
  /** A text that may have several lines: its box keeps them. */
  readonly multiline?: boolean;
  /** A list whose order is seen: each one can be moved. */
  readonly ordered?: boolean;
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
}

/** An additional shape an option asks for: the figures of the main one, by fewer dimensions. */
export interface EditorAsk {
  readonly extra: string;
  /** Its slots, which take what the main ones of the same name have. */
  readonly slots: readonly string[];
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

/** An installed widget type, with what is needed to add it to a page. */
export interface EditorWidgetType {
  readonly type: string;
  readonly version: number;
  readonly name: LocalizedName;
  readonly description: LocalizedName;
  readonly category: string;
  /** The fixed areas of a container, where other widgets go; `null` for what is not one. */
  readonly areas?: readonly string[] | null;
  /** `null`: the type carries no data. */
  readonly data: {
    readonly required: boolean;
    readonly slots: readonly EditorSlot[];
    /** It can ask a model: it asks for metrics and one result is enough (ADR 0246). */
    readonly model: boolean;
    /** It knows how to show the comparison with another period (ADR 0264). */
    readonly compare: boolean;
    /** The additional shape that draws how a measure is going over time, if it has one. */
    readonly trend: EditorTrend | null;
    /** The additional shape with the total of the measures, if it has one. */
    readonly totals: EditorTotals | null;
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
    readonly dateUnit?: DatasetColumn["dateUnit"];
  }[];
  readonly parameters: readonly EditorParameter[];
}

export interface EditorModelLevel {
  readonly name: string;
  /** `null`: one of the usual ones (day, month), which is named in the person's language. */
  readonly label: string | null;
  readonly type: DatasetColumnType;
}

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
  /**
   * Of a metric: the dimensions that filter it, each with the dataset columns it is for that metric.
   */
  readonly cuts?: Readonly<
    Record<string, readonly { readonly datasetId: string; readonly column: string }[]>
  >;
}

export interface EditorModel {
  readonly id: string;
  readonly name: string;
  readonly fields: readonly EditorModelField[];
  /** In which currencies amounts can be asked; empty if the model brings no rates. */
  readonly currencies: readonly string[];
}

/** A page document as a plain object: it may not be valid yet. */
export type DocumentObject = Record<string, unknown>;

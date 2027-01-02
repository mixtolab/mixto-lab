/**
 * What the engine of a model needs from its caller (ADR 0237). The engine opens no connections and
 * does not read the configuration database: it receives each dataset already resolved and a
 * function that runs a statement at its source.
 */
import type { Row, SqlDialect } from "@mixto/connectors";
import type {
  AccessDecision,
  AccessSubject,
  DataAccessPolicy,
  DatasetColumn,
  DatasetDefinition,
  DatasetSummaryOf,
} from "@mixto/core";
import type { DataModel } from "@mixto/core/data-model";
import type { CompiledQuery } from "../compile";
import type { DateRange } from "../dates";
import type { ModelComparisonRule } from "./compared";

/** A place where the rows of a dataset can be read (ADR 0272). */
export interface ModelPlace {
  /**
   * Which it is: a SQL connection, or the store of copies. The tables of a statement have to share
   * it.
   */
  readonly location: string;
  /**
   * It is the saved copy of the dataset. The copies are all in a single place: if a question has
   * nowhere to be answered, the table that has to be saved is one that does not have it.
   */
  readonly saved: boolean;
  readonly dialect: SqlDialect;
  /**
   * The query that delivers its rows there, with the fixed values the model gives its parameters,
   * built with its first placeholder at `firstParameter` (`compileQuery`). Two tables of the model
   * can read the same dataset with different values: `table` says for which it is built.
   *
   * `columns`: every column that is going to be read of it. Those the dataset calculates (ADR 0520) come only if
   * they are there; with one of them, the others that are not there may not come.
   */
  readonly compile: (
    firstParameter: number,
    table: string,
    columns: ReadonlySet<string>,
  ) => CompiledQuery;
}

/**
 * A dataset that summarizes a table of the model and that can answer in its place (ADR 0289). The
 * caller only offers it if it is up to date with the detail in `place`: if it came from the same
 * copy of the detail the question reads there. The engine decides whether it answers the statement.
 */
export interface ModelSummary {
  readonly datasetId: string;
  /**
   * What the summary declares: what it groups and which count each column brings (ADR 0275, point
   * 7).
   */
  readonly summaryOf: DatasetSummaryOf;
  /** Its published columns, with their type. */
  readonly columns: readonly DatasetColumn[];
  /** Its own policy: it is used only if it takes nothing from whoever asks. */
  readonly policy: DataAccessPolicy;
  /** How many rows its copy has: between two that answer, the smallest is read. */
  readonly rows: number;
  /** Where it is read. It is the same place as the copy of the detail it came from. */
  readonly place: ModelPlace;
}

/** A dataset of the model, in its published version. */
export interface ModelDataset {
  readonly definition: Pick<DatasetDefinition, "columns" | "parameters">;
  /** The dataset policy, whole: the engine decides with it and with who asks. */
  readonly policy: DataAccessPolicy;
  /**
   * Whoever asks receives no row, whatever the policy says: a dataset that reads from others is
   * seen only if all its origins are seen whole (ADR 0275).
   */
  readonly closed?: boolean;
  /** The summaries that can answer for it, up to date with its copy (ADR 0289). */
  readonly summaries?: readonly ModelSummary[];
  /**
   * Where it can be read today, first what is preferred: its saved copy and its connection. A
   * question is answered whole in a place all its tables have; if there is none, it asks for copies
   * (`needs_saved_copy`).
   */
  readonly places: readonly ModelPlace[];
}

export interface ModelStatement {
  readonly location: string;
  /**
   * The datasets the statement reads, without repeating: also the summary it reads instead of a detail.
   */
  readonly datasets: readonly string[];
  readonly query: CompiledQuery;
  /**
   * The rows the statement leaves out for permissions, already written in its text. Whoever runs it
   * passes it as `appliedAccess` to `executeQuery`, so as not to deliver estimates of what is not
   * seen.
   */
  readonly access: AccessDecision | null;
  /**
   * Some of the datasets that go in has a policy: the source's error message is neither delivered
   * nor stored (ADR 0032).
   */
  readonly governed: boolean;
}

export interface ModelStatementResult {
  readonly rows: readonly Row[];
  /** It came cut by some limit. */
  readonly truncated: boolean;
}

export interface ModelEngineInput {
  readonly model: DataModel;
  /** The unchecked question. */
  readonly question: unknown;
  /**
   * By `datasetId`. One that is missing is a dataset that is not there: what depends on it does not
   * come out.
   */
  readonly datasets: ReadonlyMap<string, ModelDataset>;
  /** Whoever asks, as the access contract sees them (ADR 0032). */
  readonly subject: AccessSubject;
  readonly workspace: {
    readonly currency: string | null;
    readonly locale: string;
    /** The zone and the first day of the week of a model that does not say its own. */
    readonly timezone: string;
    readonly weekStart: number;
  };
  /** When it is asked: the same moment for the whole question (`TODAY`). */
  readonly now: Date;
  /**
   * A comparison rule stored in the workspace (ADR 0162), read for the range being compared, or `null` if
   * there is none with that name. The caller reads the own calendar with the permissions of whoever asks.
   */
  readonly comparisonRule: (name: string, range: DateRange) => Promise<ModelComparisonRule | null>;
  /**
   * Runs a statement. What does not depend on each other is asked at once (ADR 0437): whoever gives it
   * decides how many run at a time.
   */
  readonly run: (statement: ModelStatement) => Promise<ModelStatementResult>;
}

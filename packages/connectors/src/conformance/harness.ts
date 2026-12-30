/**
 * What whoever tests a connector delivers: the connector and how to raise its test source. The
 * suite does not know what source it is. It asks the test source to load the suite data
 * (`fixture.ts`), and then does everything through the connector, as the engine would.
 *
 * A connector of the `sql` family receives queries the suite builds with its dialect. There are few
 * forms, and a test source that is not a real database has to understand them all:
 *
 * - `select * from <table>`
 * - `select * from <table> where <column> = <value>`: the value is the parameter placeholder (bare
 *   or with its type, `CAST(<placeholder> AS <type>)`, if the dialect declares `parameterTypes`), what
 *   `literal` writes in a dialect without parameters, or a single-quoted text written
 *   with the dialect's `stringEscape`.
 * - `select * from <table> where <value> < <value>`: two parameters without a column beside.
 * - two of those statements in a row, without a semicolon: it has to be an error, unless the
 *   dialect says it is not needed.
 * - a badly written query and, if it declares a read-only session, a `delete`.
 *
 * A connector of the `tabular` and `api` families receives the reads its test source says
 * correspond to each table.
 */
import type { AnyConnector, ConnectorNetwork, ReadRequest } from "../connector";
import type { FieldValues } from "../fields";
import type { CommonType } from "../values";
import type { ConformanceFixture, FixtureTableKey } from "./fixture";

/** What was saved by an earlier version of the connector, just as that version wrote it. */
export interface StoredExample {
  readonly config: Readonly<Record<string, unknown>>;
  /**
   * The options of a resource, for the `tabular` and `api` families. Mandatory if some step from
   * that version converts them (`upgrades[n].resource`).
   */
  readonly resource?: Readonly<Record<string, unknown>>;
}

/** How to read a table of the suite with a connector of the `tabular` or `api` families. */
export type FixtureRead = Omit<ReadRequest, "limits">;

/** Something that takes long: it serves to check that cancelling cuts in time. */
export type SlowRequest = { readonly sql: string } | { readonly read: FixtureRead };

/** The test source already raised, with the suite data loaded. */
export interface ConformanceSource {
  /** The network gateway that leads to the test source. */
  readonly network: ConnectorNetwork;
  /** An account that can read everything loaded. */
  readonly config: FieldValues;
  /**
   * The same data, with a credential the source rejects. It can only be missing if the connector
   * has no secret fields: without a credential there is no wrong one.
   */
  readonly wrongCredential?: FieldValues;
  /**
   * Data pointing to a server where nobody answers. It can only be missing if the connector does
   * not declare `outbound_network`: without network there is no server one cannot reach.
   */
  readonly unreachable?: FieldValues;
  /** An account that signs in but cannot read. Missing only if the source has no permissions. */
  readonly noReadPermission?: FieldValues;
  /**
   * An account that can write. With it it is checked that the connection test warns about it; that
   * it reads, or that it is rejected if the connector declares `requiresReadOnlyCredential`; and,
   * if it declares `read_only_session`, that the session still does not write.
   */
  readonly writer?: FieldValues;
  /**
   * An account that can write only on a part of what was loaded, and not on the first the source
   * lists (for example, on a single table that is not the first). With it it is checked that the
   * connection test does not say `not_detected` after looking at only a part. Missing only if the
   * source does not give permissions per resource.
   */
  readonly partialWriter?: FieldValues;
  /**
   * Where each table of the suite ended up: its path, as the catalog gives it. `undefined` if it
   * could not be created (only valid for those of odd names, with `hostileNamesUnsupported`).
   */
  path(table: FixtureTableKey): readonly string[] | undefined;
  /**
   * Where the formulas table ended up (`fixture.formulas`). Mandatory if the dialect declares
   * `formulas`: without it there is nothing to check its templates with.
   */
  formulasPath?(): readonly string[];
  /**
   * `tabular` and `api` families: how to ask for each table of the suite. If the manifest declares
   * `resource.upload`, at least one of the two the suite reads (`types` and `long`) arrives as an
   * uploaded file (`upload`): a connector that declares uploads tests them (ADR 0100).
   */
  read?(table: FixtureTableKey): FixtureRead;
  /**
   * `tabular` and `api` families: a read of something that does not exist, which the source has to
   * reject as `configuration`. What is asked carries the mark the suite delivers (in the path, in
   * the name, wherever the source receives it), to look for it afterwards in the error's fixed
   * message. It is mandatory when the reads do not bring `resource`: with a catalog resource, the
   * suite builds the non-existent path on its own.
   */
  missingRead?(marker: string): FixtureRead;
  /**
   * Why the source does not admit the odd names, if they were not created. It stays in the report.
   */
  readonly hostileNamesUnsupported?: string;
  /**
   * A query or read that takes several seconds to deliver everything. Without it it cannot be
   * checked that cancelling cuts, and a connector that declares `cancel` does not pass.
   */
  readonly slow?: SlowRequest;
  /**
   * How many queries are still running in the source. With it, the suite also checks that
   * cancelling stops the work in the source, as the `cancel` capability promises.
   */
  activeWork?(): Promise<number>;
  /** Shuts down the source and deletes what was loaded. */
  stop(): Promise<void>;
}

export interface ConformanceHarness {
  /** The connector being tested. */
  readonly connector: AnyConnector;
  /** Raises the test source and loads the suite data into it. */
  start(fixture: ConformanceFixture): Promise<ConformanceSource>;
  /**
   * An example of what was saved by each `settingsVersion` before the current one, without skipping
   * any. Without it it cannot be known whether the conversion works.
   */
  readonly storedExamples?: Readonly<Record<number, StoredExample>>;
  /** Types the source cannot store as they are. Their columns are not loaded or tested. */
  readonly unsupportedTypes?: readonly CommonType[];
  /**
   * The first and last instant the source stores, if they do not reach years 0001 and 9999. Those of
   * the formulas table that fall outside are loaded empty.
   */
  readonly instantRange?: readonly [first: string, last: string];
  /** How long it can take to cut a cancelled call. By default, 5 seconds. */
  readonly abortWithinMs?: number;
  /** How long each check can take. By default, 60 seconds. */
  readonly checkTimeoutMs?: number;
}

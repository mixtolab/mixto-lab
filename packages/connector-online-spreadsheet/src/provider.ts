/**
 * What an online spreadsheet provider delivers to the connector. Everything particular to a
 * provider (how it identifies itself, which addresses it calls, how it asks for the values of a
 * sheet and what each error says) lives in an adapter that meets `SheetsProvider`; the rest of the
 * connector knows of no provider. Adding another one is writing its adapter and noting it in
 * `providers.ts`.
 *
 * An adapter delivers the cells already as text or empty (`Cell`): it is what the type inference of
 * task 17 reads, the same one a text table uses. A date, a time or a date with time goes in as its
 * ISO text (`2031-03-04`, `08:15:30`, `2031-03-04T08:15:30`, without a zone), whatever the
 * spreadsheet language and the format it is shown with.
 */
import type {
  ConnectorField,
  ConnectorLog,
  ConnectorNetwork,
  FieldValues,
  NetworkTarget,
  WriteAccess,
} from "@mixto/connectors";

/** A cell: its text, or `null` if it is empty. */
export type Cell = string | null;

/** What is read from a sheet: its rows (each one may be shorter or longer than another). */
export interface Grid {
  readonly rows: Cell[][];
  /** What the response weighed, in bytes. */
  readonly bytes: number;
}

/** What to read: the spreadsheet, the sheet and, if requested, a range within it. */
export interface GridTarget {
  /** The spreadsheet, already reduced to its identifier. */
  readonly spreadsheet: string;
  readonly sheet: string;
  /** The range within the sheet, or `null` for the whole sheet. */
  readonly range: string | null;
}

/** The connection already open against a provider. It stores nothing outside its memory. */
export interface ProviderSession {
  /**
   * Which servers it is going to call: the network gateway checks each destination before the test.
   */
  readonly targets: readonly NetworkTarget[];
  /**
   * Identifies itself to the provider. It fails with `authentication` if the credential is no good.
   */
  authenticate(signal: AbortSignal): Promise<void>;
  /** Checks that the credential can read a spreadsheet. */
  checkRead(spreadsheet: string, signal: AbortSignal): Promise<void>;
  /**
   * Finds out whether the account can edit some spreadsheet. It is only for the connection test: it
   * asks for its own permission, also read-only, which the load and the read never ask for, and
   * talks to a server `targets` does not name (if it does not answer, the test goes on). It checks
   * `spreadsheet` (the test spreadsheet, if any) and all the ones the account sees, up to
   * `maxFiles`:
   * - some can be edited: `detected`;
   * - all were seen and none: `not_detected`;
   * - the account sees no spreadsheet: `unknown`, with no reason to give (nothing was looked at);
   * - anything else (the permission was not granted, it did not answer, there are more than the
   *   cap): it throws `SourceError`, and the caller takes it as `unknown` with that reason. No
   *   name, identifier or address comes out of the listing.
   */
  checkWrite(options: {
    readonly spreadsheet: string | null;
    readonly maxFiles: number;
    readonly signal: AbortSignal;
  }): Promise<WriteAccess>;
  /**
   * Reads the whole sheet at once: what it delivers are the values of a single read, even if to
   * know which are dates the adapter makes more requests (the cells of the columns with numbers,
   * with their value and their format, ADR 0128) and checks cell by cell that they bring the same
   * values: no value comes out with another's format. If what was read goes over `maxBytes` (all
   * requests add up), it fails with `limit_exceeded`: it never delivers the sheet cut off.
   */
  readGrid(
    target: GridTarget,
    options: { readonly maxBytes: number | undefined; readonly signal: AbortSignal },
  ): Promise<Grid>;
}

export interface SheetsProvider {
  /** How it is named in the connection's `provider` field. */
  readonly id: string;
  /** The connection fields that belong to this provider, all with `visibleWhen` by its `id`. */
  readonly fields: readonly ConnectorField[];
  /** From what the person wrote (an address or an identifier) to the spreadsheet. */
  spreadsheetOf(text: string): string;
  /**
   * Checks what was asked to be read, without touching the network. It throws `configuration` if it
   * is no good.
   */
  targetOf(options: {
    readonly spreadsheet: string;
    readonly sheet: string;
    readonly range: string;
  }): GridTarget;
  /**
   * Reads the connection data and sets up the session. It throws `configuration` if it is no good.
   */
  /** `log` is the context's log: without it (a test without context) what is noted is left out. */
  open(config: FieldValues, network: ConnectorNetwork, log?: ConnectorLog): ProviderSession;
}

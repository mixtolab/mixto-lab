/**
 * What a file provider delivers to the connector. Everything particular to a provider (how it
 * identifies itself, which servers it calls, how it finds the file that was chosen and how it
 * downloads it, and what each error says) lives in an adapter that meets `FileProvider`; the rest of
 * the connector knows of no provider. Adding another one is writing its adapter and noting it in
 * `providers/index.ts`.
 *
 * An adapter delivers the bytes of the file as they are: how they are read (separated text or an
 * Excel workbook) is decided by the same reading an uploaded file uses (`@mixto/source-kit`).
 */
import type {
  ConnectorField,
  ConnectorNetwork,
  FieldValues,
  NetworkTarget,
  WriteAccess,
} from "@mixto/connectors";

/** The file that is going to be read, already checked and without having touched the network. */
export interface FileTarget {
  /**
   * The file name, to know its format by the extension. Never the whole address: a link is a
   * secret.
   */
  readonly name: string;
}

/** A download in progress: the response already arrived and its body is read by chunks. */
export interface Download {
  /** The size the source announced, if it said. */
  readonly size: number | null;
  /**
   * The bytes, from start to end, without going over `maxBytes`. Stopping the read releases the
   * download.
   */
  readonly body: AsyncIterable<Uint8Array>;
}

/** The connection already open against a provider. It stores nothing outside its memory. */
export interface ProviderSession {
  /**
   * Which servers it is going to call: the network gateway checks each destination before the test.
   */
  readonly targets: readonly NetworkTarget[];
  /**
   * Identifies itself to the provider. It fails with `authentication` if the credential is no good,
   * and with `unavailable` or `timeout` if it is not reached. Returns `false` if with what there is
   * it cannot be known (a link to a folder without a test file): the step is skipped.
   */
  authenticate(signal: AbortSignal): Promise<boolean>;
  /**
   * Checks that what was chosen can be read: the test file, or the folder. It fails with
   * `permission` if the credential cannot read it. Returns `false` if there is nothing to test it
   * with.
   */
  checkRead(signal: AbortSignal): Promise<boolean>;
  /**
   * Finds out whether the credential can write. Only for the connection test. A provider that has
   * no way to know it without trying to write returns `unknown`.
   */
  checkWrite(signal: AbortSignal): Promise<WriteAccess>;
  /**
   * Checks the file that was requested, without touching the network. It throws `configuration` if
   * it is no good.
   */
  targetOf(file: string): FileTarget;
  /**
   * Downloads the file. If it goes over `maxBytes`, it fails with `limit_exceeded`: it never
   * delivers a cut file. If it does not exist, `configuration`; if the credential cannot read it,
   * `permission`.
   */
  download(
    target: FileTarget,
    options: { readonly maxBytes: number | undefined; readonly signal: AbortSignal },
  ): Promise<Download>;
}

export interface FileProvider {
  /** How it is named in the connection's `provider` field. */
  readonly id: string;
  /**
   * Reads the connection data and sets up the session. It throws `configuration` if it is no good.
   */
  open(config: FieldValues, network: ConnectorNetwork): ProviderSession;
}

/** The connection fields of a provider, all with `visibleWhen` by its `id`. */
export type ProviderFields = readonly ConnectorField[];

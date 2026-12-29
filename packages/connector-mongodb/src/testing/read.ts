/** Read a whole collection in a test, with the options that are not said at their default value. */
import type {
  AnyConnector,
  ColumnInfo,
  CommonType,
  ConnectorContext,
  ExecutionLimits,
  Row,
} from "@mixto/connectors";
import { createMongodbConnector } from "../connector";
import type { MongodbConfig, MongodbResourceOptions } from "../settings";
import { testContext } from "./database";

export const LIMITS: ExecutionLimits = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 30_000 };

export interface TestRead {
  readonly options: Partial<MongodbResourceOptions>;
  readonly typeOverrides?: Readonly<Record<string, CommonType>>;
  readonly limits?: Partial<ExecutionLimits>;
}

export interface ReadResult {
  readonly columns: readonly ColumnInfo[];
  readonly rows: readonly Row[];
  /** The rows as objects, by the name of their column. */
  readonly records: readonly Record<string, Row[number]>[];
  /** The type of each column. */
  readonly types: Readonly<Record<string, CommonType>>;
  readonly bytesRead: number | undefined;
}

export async function readAll(
  config: MongodbConfig,
  { options, typeOverrides, limits }: TestRead,
  context: ConnectorContext = testContext(),
): Promise<ReadResult> {
  const connector: AnyConnector = createMongodbConnector();
  const session = await connector.open(config, context);
  try {
    if (session.read === undefined) throw new Error("the session has no read");
    const cursor = await session.read(
      {
        options,
        limits: { ...LIMITS, ...limits },
        ...(typeOverrides === undefined ? {} : { typeOverrides }),
      },
      { signal: context.signal },
    );
    try {
      const rows: Row[] = [];
      for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
        rows.push(...batch);
      }
      const { columns } = cursor;
      return {
        columns,
        rows,
        records: rows.map((row) =>
          Object.fromEntries(columns.map((column, i) => [column.name, row[i] ?? null])),
        ),
        types: Object.fromEntries(columns.map((column) => [column.name, column.type])),
        bytesRead: cursor.stats().bytesRead,
      };
    } finally {
      await cursor.close();
    }
  } finally {
    await session.close();
  }
}

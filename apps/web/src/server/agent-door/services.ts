/** What the app passes to `run` of each tool, besides who calls (`ToolContext`). */
import type { ConnectorRegistry } from "@mixto/connectors";
import type { Logger } from "@mixto/core";
import type { Database } from "@mixto/db";
import type { WidgetRegistry } from "@mixto/widgets";
import type { QueryRunDeps } from "../query-run";
import type { ShapeRunner } from "../shape-runner";

export interface AgentToolServices {
  readonly db: Database;
  readonly logger: Logger;
  /** The installed widget types. No tool names one. */
  readonly widgets: WidgetRegistry;
  /** The installed connectors. No tool names one. */
  readonly connectors: ConnectorRegistry;
  /** The query engine. A tool that reads data goes through it, and always as an agent. */
  readonly query: QueryRunDeps;
  /**
   * Whoever calculates the shapes. Without it, the process thread group; tests pass one of their own.
   */
  readonly runner?: ShapeRunner | undefined;
}

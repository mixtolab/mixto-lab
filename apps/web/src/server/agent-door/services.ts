/** Lo que la app le pasa a `run` de cada herramienta, además de quién llama (`ToolContext`). */
import type { ConnectorRegistry } from "@mixto/connectors";
import type { Logger } from "@mixto/core";
import type { Database } from "@mixto/db";
import type { WidgetRegistry } from "@mixto/widgets";
import type { QueryRunDeps } from "../query-run";
import type { ShapeRunner } from "../shape-runner";

export interface AgentToolServices {
  readonly db: Database;
  readonly logger: Logger;
  /** Los tipos de widget instalados. Ninguna herramienta nombra uno. */
  readonly widgets: WidgetRegistry;
  /** Los conectores instalados. Ninguna herramienta nombra uno. */
  readonly connectors: ConnectorRegistry;
  /** El motor de consultas. Una herramienta que lee datos pasa por él, y siempre como agente. */
  readonly query: QueryRunDeps;
  /** Quien calcula las formas. Sin él, el grupo de hilos del proceso; las pruebas pasan uno propio. */
  readonly runner?: ShapeRunner | undefined;
}

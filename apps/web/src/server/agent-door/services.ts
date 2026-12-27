/** Lo que la app le pasa a `run` de cada herramienta, además de quién llama (`ToolContext`). */
import type { ConnectorRegistry } from "@mixto/connectors";
import type { Logger } from "@mixto/core";
import type { Database } from "@mixto/db";
import type { WidgetRegistry } from "@mixto/widgets";

export interface AgentToolServices {
  readonly db: Database;
  readonly logger: Logger;
  /** Los tipos de widget instalados. Ninguna herramienta nombra uno. */
  readonly widgets: WidgetRegistry;
  /** Los conectores instalados. Ninguna herramienta nombra uno. */
  readonly connectors: ConnectorRegistry;
}

/**
 * Qué puede recibir un agente de los datos de una conexión (ADR 0271). Lo elige quien administra la
 * conexión; sin elección, vale el nivel que fija la instalación.
 *
 * No depende de quién autorizó al agente: una persona puede ver las filas en la app y su agente no.
 * Lo aplica el motor de consultas en cada ejecución pedida por un agente, no cada herramienta.
 */

/** Del más cerrado al más abierto. */
export const AGENT_OUTPUT_LEVELS = [
  /** Nombres, columnas y tipos. Ningún valor. */
  "structure",
  /** Además, cifras que salen de juntar filas, con la regla de `AgentSummaryRule`. */
  "aggregates",
  /** Además, filas, con las columnas sensibles vacías. */
  "rows",
] as const;
export type AgentOutputLevel = (typeof AGENT_OUTPUT_LEVELS)[number];

/** De qué columnas recibe el menor y el mayor, que son el valor de una fila. De menos a más. */
export const AGENT_EXTREMES = ["none", "ranges", "all"] as const;
export type AgentExtremes = (typeof AGENT_EXTREMES)[number];

/** Con «solo cifras resumidas», qué cuenta como resumida. Lo elige quien administra la conexión. */
export interface AgentSummaryRule {
  /** Cuántas filas tiene que haber detrás de una cifra para entregarla. Con 1, cualquiera. */
  readonly minRows: number;
  /** `ranges`: solo de números, fechas y horas. */
  readonly extremes: AgentExtremes;
}

/** Con qué parte una conexión, hasta que alguien elija otra cosa en su pantalla. */
export const AGENT_SUMMARY_INITIAL: AgentSummaryRule = { minRows: 2, extremes: "ranges" };

/** Lo que eligió una conexión, con el nivel ya resuelto. */
export interface AgentOutputPolicy extends AgentSummaryRule {
  readonly level: AgentOutputLevel;
}

/** Lo que una ejecución le va a entregar a un agente. */
export type AgentAnswer =
  | { readonly kind: "rows" }
  | ({ readonly kind: "aggregates" } & AgentSummaryRule);

/** Si lo elegido alcanza para entregar eso. */
export function agentOutputCovers(policy: AgentOutputPolicy, answer: AgentAnswer): boolean {
  if (policy.level === "rows") return true;
  if (policy.level === "structure" || answer.kind === "rows") return false;
  return (
    answer.minRows >= policy.minRows &&
    AGENT_EXTREMES.indexOf(answer.extremes) <= AGENT_EXTREMES.indexOf(policy.extremes)
  );
}

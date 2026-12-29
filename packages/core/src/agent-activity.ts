/**
 * Interruptor, límites y actividad de los agentes que entran por la puerta (F2b tarea 12,
 * ADR 0281). Las cifras de aquí son el valor de fábrica: cada espacio puede fijar las suyas.
 */

/** Llamadas que una autorización puede hacer en una ventana de 24 horas. Propuesta, no pedida. */
export const AGENT_CALLS_PER_DAY_DEFAULT = 5000;
/** El tope que se puede fijar. Sin un máximo, el límite no limitaría nada. */
export const AGENT_CALLS_PER_DAY_MAX = 1_000_000;
/** Días que se guarda la actividad de las llamadas. Propuesta, no pedida. */
export const AGENT_CALL_RETENTION_DAYS_DEFAULT = 90;
/** El plazo más largo que se puede fijar. */
export const AGENT_CALL_RETENTION_DAYS_MAX = 3650;
/** La ventana del tope diario. */
export const AGENT_CALLS_WINDOW_MS = 24 * 60 * 60_000;

/** Cómo terminó una llamada que quedó anotada. Es la lista de `@mixto/tools`, copiada a mano. */
export const AGENT_CALL_OUTCOMES = [
  "ok",
  "denied",
  "limited",
  "rejected",
  "interrupted",
  "withheld",
  "failed",
] as const;
export type AgentCallOutcome = (typeof AGENT_CALL_OUTCOMES)[number];

/** Por qué una llamada se frenó sin hacerse (`agents_off`: el interruptor del espacio estaba apagado). */
export const AGENT_LIMIT_REASONS = ["per_minute", "per_day", "agents_off"] as const;
export type AgentLimitReason = (typeof AGENT_LIMIT_REASONS)[number];

/** Lo que se guarda de un espacio. Sin fila, la puerta está apagada y valen las cifras de fábrica. */
export interface AgentSettings {
  readonly enabled: boolean;
  /** Nulo: vale `AGENT_CALLS_PER_DAY_DEFAULT`. */
  readonly callsPerDay: number | null;
  /** Días que se guarda la actividad. Nulo: vale `AGENT_CALL_RETENTION_DAYS_DEFAULT`. */
  readonly retentionDays: number | null;
}

export const AGENT_SETTINGS_OFF: AgentSettings = Object.freeze({
  enabled: false,
  callsPerDay: null,
  retentionDays: null,
});

export const effectiveCallsPerDay = (settings: AgentSettings): number =>
  settings.callsPerDay ?? AGENT_CALLS_PER_DAY_DEFAULT;

export const effectiveRetentionDays = (settings: AgentSettings): number =>
  settings.retentionDays ?? AGENT_CALL_RETENTION_DAYS_DEFAULT;

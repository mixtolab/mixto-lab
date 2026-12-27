/**
 * El estado de un formulario de política de caché (dataset o conexión), sin pantalla: de la
 * política guardada al formulario y del formulario a la política. Lo usan los dos formularios
 * (ADR 0041; la conexión, tarea 31 de F1), así que escriben y validan igual.
 */
import {
  type CachePolicyDto,
  type DurationUnit,
  joinDuration,
  STALE_MAX_SECONDS,
  splitDuration,
} from "./cache-api";

export type PolicyKind = "inherit" | CachePolicyDto["kind"];
export const POLICY_KINDS: readonly PolicyKind[] = [
  "inherit",
  "none",
  "duration",
  "daily_at",
  "manual",
];

export interface PolicyFormState {
  kind: PolicyKind;
  amount: string;
  unit: DurationUnit;
  time: string;
}

/** El formulario, partiendo de la política propia (o de "heredar" si no tiene). */
export function policyFormOf(own: CachePolicyDto | null): PolicyFormState {
  const base: PolicyFormState = { kind: "inherit", amount: "15", unit: "minutes", time: "06:00" };
  if (own === null) return base;
  if (own.kind === "duration") {
    const { amount, unit } = splitDuration(own.seconds);
    return { ...base, kind: "duration", amount: String(amount), unit };
  }
  if (own.kind === "daily_at") return { ...base, kind: "daily_at", time: own.time };
  return { ...base, kind: own.kind };
}

/**
 * La política que dice el formulario: `null` si hereda, o `undefined` si lo escrito todavía no
 * es válido (no se puede guardar).
 */
export function policyFromForm(form: PolicyFormState): CachePolicyDto | null | undefined {
  switch (form.kind) {
    case "inherit":
      return null;
    case "none":
    case "manual":
      return { kind: form.kind };
    case "duration": {
      const amount = Number(form.amount);
      if (!Number.isInteger(amount) || amount < 1) return undefined;
      return { kind: "duration", seconds: joinDuration(amount, form.unit) };
    }
    case "daily_at":
      return /^([01]\d|2[0-3]):[0-5]\d$/.test(form.time)
        ? { kind: "daily_at", time: form.time }
        : undefined;
  }
}

/** "Servir y refrescar" (ADR 0111): encendido o no, y hasta cuánto después de vencido. */
export interface StaleFormState {
  on: boolean;
  amount: string;
  unit: DurationUnit;
}

/** Lo que propone la pantalla al encender la opción: una hora. */
export const STALE_DEFAULT_SECONDS = 3600;

export function staleFormOf(seconds: number | null): StaleFormState {
  const { amount, unit } = splitDuration(seconds ?? STALE_DEFAULT_SECONDS);
  return { on: seconds !== null, amount: String(amount), unit };
}

/**
 * Qué le avisa la pantalla a quien enciende la opción, según la ficha del dataset:
 * - `notAvailable`: la fuente no permite entregar lo vencido (se dice siempre, encendida o no);
 * - `noEffect`: encendida, pero la política que rige hoy no vence por tiempo;
 * - `unconfirmedReads`: encendida, y la conexión tiene umbral de aviso: los refrescos corren en
 *   segundo plano sin pedir la confirmación que sí se le pide a quien ejecuta (ADR 0111, decisión
 *   del equipo del 22-nov-2026). Sin umbral en la conexión no hay nada que avisar.
 */
export function staleNotices(
  stale: { available: boolean; applies: boolean; unconfirmedReads: boolean },
  on: boolean,
): { notAvailable: boolean; noEffect: boolean; unconfirmedReads: boolean } {
  return {
    notAvailable: !stale.available,
    noEffect: on && !stale.applies,
    unconfirmedReads: on && stale.unconfirmedReads,
  };
}

/**
 * Los segundos que dice el formulario: `null` si está apagado, o `undefined` si lo escrito no vale
 * (un entero de 1 segundo a 7 días).
 */
export function staleFromForm(form: StaleFormState): number | null | undefined {
  if (!form.on) return null;
  const amount = Number(form.amount);
  if (!Number.isInteger(amount) || amount < 1) return undefined;
  const seconds = joinDuration(amount, form.unit);
  return seconds <= STALE_MAX_SECONDS ? seconds : undefined;
}

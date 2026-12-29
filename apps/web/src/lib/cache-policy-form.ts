/**
 * The state of a cache policy form (dataset or connection), without a screen: from the saved policy
 * to the form and from the form to the policy. Both forms use it (ADR 0041; the connection, F1 task
 * 31), so they write and validate the same.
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

/** The form, starting from the own policy (or from "inherit" if it has none). */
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
 * The policy the form says: `null` if it inherits, or `undefined` if what was typed is not yet
 * valid (it cannot be saved).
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

/** "Serve and refresh" (ADR 0111): on or not, and up to how long after expiry. */
export interface StaleFormState {
  on: boolean;
  amount: string;
  unit: DurationUnit;
}

/** What the screen proposes on turning the option on: one hour. */
export const STALE_DEFAULT_SECONDS = 3600;

export function staleFormOf(seconds: number | null): StaleFormState {
  const { amount, unit } = splitDuration(seconds ?? STALE_DEFAULT_SECONDS);
  return { on: seconds !== null, amount: String(amount), unit };
}

/**
 * What the screen warns whoever turns the option on, according to the dataset sheet:
 * - `notAvailable`: the source does not allow delivering the expired (always said, on or not);
 * - `noEffect`: on, but the policy that rules today does not expire by time;
 * - `unconfirmedReads`: on, and the connection has a warning threshold: refreshes run in the
 *   background without asking for the confirmation that is asked of whoever runs (ADR 0111, team
 *   decision of 22-Nov-2026). Without a threshold on the connection there is nothing to warn.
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
 * The seconds the form says: `null` if it is off, or `undefined` if what was typed is not valid (an
 * integer from 1 second to 7 days).
 */
export function staleFromForm(form: StaleFormState): number | null | undefined {
  if (!form.on) return null;
  const amount = Number(form.amount);
  if (!Number.isInteger(amount) || amount < 1) return undefined;
  const seconds = joinDuration(amount, form.unit);
  return seconds <= STALE_MAX_SECONDS ? seconds : undefined;
}

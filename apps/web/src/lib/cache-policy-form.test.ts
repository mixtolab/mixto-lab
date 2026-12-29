/**
 * The state of the cache policy form, shared by the dataset and the connection (task 31 of F1):
 * from the policy to the form and back, without a screen.
 */
import { describe, expect, it } from "vitest";
import type { CachePolicyDto } from "./cache-api";
import {
  policyFormOf,
  policyFromForm,
  STALE_DEFAULT_SECONDS,
  staleFormOf,
  staleFromForm,
  staleNotices,
} from "./cache-policy-form";

describe("de la política guardada al formulario y de vuelta", () => {
  const policies: (CachePolicyDto | null)[] = [
    null,
    { kind: "none" },
    { kind: "manual" },
    { kind: "duration", seconds: 600 },
    { kind: "duration", seconds: 7200 },
    { kind: "duration", seconds: 45 },
    { kind: "daily_at", time: "06:30" },
  ];

  it.each(policies)("ida y vuelta de %o", (policy) => {
    expect(policyFromForm(policyFormOf(policy))).toEqual(policy);
  });

  it("una duración se muestra en la unidad más grande que da un entero", () => {
    expect(policyFormOf({ kind: "duration", seconds: 7200 })).toMatchObject({
      amount: "2",
      unit: "hours",
    });
    expect(policyFormOf({ kind: "duration", seconds: 90 })).toMatchObject({
      amount: "90",
      unit: "seconds",
    });
  });

  it("lo escrito que no vale no se puede guardar", () => {
    const base = policyFormOf({ kind: "duration", seconds: 60 });
    for (const amount of ["", "0", "-3", "1.5", "abc"]) {
      expect(policyFromForm({ ...base, amount }), amount).toBeUndefined();
    }
    const daily = policyFormOf({ kind: "daily_at", time: "06:00" });
    for (const time of ["", "24:00", "6:00", "06:60"]) {
      expect(policyFromForm({ ...daily, time }), time).toBeUndefined();
    }
  });

  it("cambiar de tipo no arrastra lo del tipo anterior", () => {
    const form = { ...policyFormOf({ kind: "duration", seconds: 600 }), kind: "manual" as const };
    expect(policyFromForm(form)).toEqual({ kind: "manual" });
  });
});

describe("servir y refrescar (ADR 0111)", () => {
  it("apagada propone una hora, y encenderla devuelve esos segundos", () => {
    const off = staleFormOf(null);
    expect(off.on).toBe(false);
    expect(staleFromForm(off)).toBeNull();
    const on = { ...off, on: true };
    expect(staleFromForm(on)).toBe(STALE_DEFAULT_SECONDS);
    expect(on).toMatchObject({ amount: "1", unit: "hours" });
  });

  it("ida y vuelta de lo guardado", () => {
    for (const seconds of [1, 90, 600, 3600, 86_400, 604_800]) {
      expect(staleFromForm(staleFormOf(seconds))).toBe(seconds);
    }
  });

  it("de un segundo a siete días: fuera de eso no se puede guardar", () => {
    const base = { on: true, amount: "1", unit: "seconds" as const };
    for (const amount of ["", "0", "-1", "1.5", "abc"]) {
      expect(staleFromForm({ ...base, amount }), amount).toBeUndefined();
    }
    expect(staleFromForm({ on: true, amount: "168", unit: "hours" })).toBe(604_800);
    expect(staleFromForm({ on: true, amount: "169", unit: "hours" })).toBeUndefined();
    expect(staleFromForm({ on: true, amount: "604801", unit: "seconds" })).toBeUndefined();
    // Off, what is written does not matter.
    expect(staleFromForm({ on: false, amount: "abc", unit: "hours" })).toBeNull();
  });

  it("avisa que los refrescos no piden confirmar solo si la opción está encendida y la conexión tiene umbral", () => {
    const base = { available: true, applies: true, unconfirmedReads: false };
    const quiet = { notAvailable: false, noEffect: false, unconfirmedReads: false };
    // Without a threshold on the connection there is nothing to warn, on or off.
    expect(staleNotices(base, true)).toEqual(quiet);
    expect(staleNotices(base, false)).toEqual(quiet);
    // With a threshold: on turning it on, yes; off, no.
    const threshold = { ...base, unconfirmedReads: true };
    expect(staleNotices(threshold, true)).toEqual({ ...quiet, unconfirmedReads: true });
    expect(staleNotices(threshold, false)).toEqual(quiet);
    // The other two warnings stay as they were.
    expect(staleNotices({ ...base, available: false }, false).notAvailable).toBe(true);
    expect(staleNotices({ ...base, applies: false }, true).noEffect).toBe(true);
    expect(staleNotices({ ...base, applies: false }, false).noEffect).toBe(false);
  });
});

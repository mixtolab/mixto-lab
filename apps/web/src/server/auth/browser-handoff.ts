/**
 * Signing in with a provider from the desktop app (ADR 0383). Google does not let anybody sign in
 * inside the window of an app, so the person does it in their browser, and the window waits. The
 * browser comes back to this same server, on this computer, without the flow cookie, which only the
 * window has: what it brings is left here under the `state` of that flow, and the window picks it up
 * and finishes with its cookie, the same as always.
 *
 * It is kept in memory: the desktop app is a single process, and what is lost is asked for again.
 */
import { OIDC_FLOW_TTL_MS } from "./oidc";

interface Waiting {
  /** Where the person signs in, to be able to open it again. */
  target: string;
  /** Who the screen says it is waiting for. */
  provider: string;
  /** Where the window goes if the person leaves it. */
  back: string;
  /** Where that provider returns people: the window finishes there. */
  callback: string;
  until: number;
  returned?: string;
}

const MAX_WAITING = 50;
const holder = globalThis as typeof globalThis & { __mixtoWaiting?: Map<string, Waiting> };

function waiting(now: number): Map<string, Waiting> {
  holder.__mixtoWaiting ??= new Map();
  const all = holder.__mixtoWaiting;
  for (const [state, entry] of all) if (entry.until <= now) all.delete(state);
  return all;
}

export function expectReturn(
  state: string,
  entry: Pick<Waiting, "target" | "provider" | "back" | "callback">,
  now = Date.now(),
): void {
  const all = waiting(now);
  // The oldest is the first of a map.
  const [oldest] = all.keys();
  if (all.size >= MAX_WAITING && oldest !== undefined) all.delete(oldest);
  all.set(state, { ...entry, until: now + OIDC_FLOW_TTL_MS });
}

export function readWaiting(state: string | null, now = Date.now()): Waiting | null {
  return state === null ? null : (waiting(now).get(state) ?? null);
}

/** Leaves what the browser brought. False: nobody is waiting for that. */
export function leaveReturn(params: URLSearchParams, now = Date.now()): boolean {
  const entry = readWaiting(params.get("state"), now);
  if (entry === null) return false;
  entry.returned ??= params.toString();
  return true;
}

/** Picks it up, once. */
export function takeReturn(state: string, now = Date.now()): URLSearchParams | null {
  const all = waiting(now);
  const returned = all.get(state)?.returned;
  if (returned === undefined) return null;
  all.delete(state);
  return new URLSearchParams(returned);
}

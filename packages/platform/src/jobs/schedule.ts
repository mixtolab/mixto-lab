/**
 * When a task runs. In F0 there is a single form: every so many minutes or hours (`every 1m`,
 * `every 15m`, `every 1h`). Runs fall on exact multiples of the interval counted from the start of
 * Unix time, so two instances compute the same turn.
 *
 * Calendar schedules (every Monday at 8 in the workspace's time zone) arrive with the scheduled
 * tasks of F4, as another form of this same text.
 */
const EVERY = /^every ([1-9][0-9]*)(m|h)$/;
const MINUTE = 60_000;

export interface Schedule {
  everyMs: number;
}

export function parseSchedule(text: string): Schedule | undefined {
  const match = EVERY.exec(text);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2];
  if (unit === "m" && amount <= 1440) return { everyMs: amount * MINUTE };
  if (unit === "h" && amount <= 24) return { everyMs: amount * 60 * MINUTE };
  return undefined;
}

/** The first turn after `at` (never equal): the current run has already been taken. */
export function nextRunAfter(schedule: Schedule, at: Date): Date {
  const step = schedule.everyMs;
  return new Date((Math.floor(at.getTime() / step) + 1) * step);
}

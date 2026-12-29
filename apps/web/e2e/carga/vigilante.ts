/**
 * The watcher of P4 (ADR 0114, with the change of ADR 0118, second round). It judges, after the run, each
 * take from the long query queue and each slot delivered, with the history the triggers of `world.ts` leave.
 * The reference comes from the text of P4, not from the code it watches:
 *
 * - (a) "in a connection's queue, the next to receive a slot is the one whose person holds fewer
 *   slots in that connection, and if they tie, the one that arrived first";
 * - "the long query queue is taken by turns between people, not by arrival", except the
 *   exception of 0118: the active one of the signal goes first, and whoever arrives afterwards waits
 *   at most one call. Nothing else is exempted.
 *
 * The hard part is knowing what the judged transaction saw when it decided: it reads in several statements,
 * and the trigger notes in another, later. The watcher only marks what it can prove:
 *
 * - G, the snapshot of the last history row noted before the judged transaction started
 *   (clock earlier than its `now()`), is earlier than everything that transaction read. What a
 *   transaction visible in G wrote, it saw.
 * - What was written by a transaction that is not visible in G and that received its number before
 *   the judged one may have been seen or not, or have held the lock of its row when the judged one
 *   skipped it: what it touches is left out of the judgement (`concurrent`). That covers another take
 *   at the same time, the test bringing `run_after` forward and a slot released at the same time.
 *   The order is that of the numbers, not of a clock: Postgres assigns them one at a time, on the
 *   first write or the first lock of each transaction.
 *
 * Assumptions (the PR says them): the server clock does not go back during the run (which G it is comes from
 * it, and nothing else; if it goes back, it is noticed without a clock and the test fails with that:
 * `clockWentBack`), whoever writes another person's query receives their number on taking its lock (the queue
 * takes one at a time, and the test brings `run_after` forward one at a time), and what leaves no version did
 * not change anything that matters. The watcher does not see a transaction that is undone or a lock on a row
 * that does not get written (`skip locked` skips that row, and here no reason why is left). If they fail, the
 * watcher may give a false red; data is never lost or corrupted. That is why a skip brings its history
 * (`explainTurnSkip`).
 */
import type { Database } from "@mixto/db";
import { sql } from "drizzle-orm";

// ── Transaction snapshots ──────────────────────────────────────────────────────────────

export interface Snap {
  xmin: bigint;
  xmax: bigint;
  xip: ReadonlySet<bigint>;
}

/** `xmin:xmax:xip,xip,...`, the text of a `pg_snapshot`. */
export function parseSnap(text: string): Snap {
  const [xmin = "0", xmax = "0", xip = ""] = text.split(":");
  return {
    xmin: BigInt(xmin),
    xmax: BigInt(xmax),
    xip: new Set(
      xip
        .split(",")
        .filter((each) => each !== "")
        .map(BigInt),
    ),
  };
}

/** Whether the snapshot sees what `xid` wrote (already committed when the snapshot was taken). */
export function sees(snap: Snap, xid: bigint): boolean {
  return xid < snap.xmin || (xid < snap.xmax && !snap.xip.has(xid));
}

interface Stamp {
  seq: number;
  xid: bigint;
  snap: Snap;
  /** `now()` of the transaction that wrote, in microseconds. */
  txNow: bigint;
  /** `clock_timestamp()` on noting, in microseconds. */
  clock: bigint;
}

export interface JobVersion extends Stamp {
  jobId: string;
  userId: string;
  connectionId: string;
  refresh: boolean;
  status: string;
  runAfter: bigint;
  leaseUntil: bigint | null;
  claimedAt: bigint | null;
}

export interface SlotVersion extends Stamp {
  op: "I" | "U" | "D";
  slotId: string;
  connectionId: string;
  userId: string;
  background: boolean;
  state: string;
  createdAt: bigint;
  expiresAt: bigint;
  maxConcurrent: number;
  maxPerPerson: number;
  /**
   * The signal version read by the transaction that wrote the slot (`whole:<n>,async:<n>`, or
   * `none` without rows); `null` if it did not read it.
   */
  seen: string | null;
}

export interface SignalVersion extends Stamp {
  family: string;
  members: string[];
  lastGranted: boolean;
}

export interface WatchHistory {
  jobs: JobVersion[];
  slots: SlotVersion[];
  signals: SignalVersion[];
}

/** The snapshot G of a transaction that started at `txNow`: the last one noted before. */
function photoBefore(stamps: readonly Stamp[], txNow: bigint): Stamp | undefined {
  // `stamps` goes ordered by clock.
  let lo = 0;
  let hi = stamps.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((stamps[mid] as Stamp).clock < txNow) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? undefined : stamps[lo - 1];
}

/**
 * Whether what `xid` wrote was committed when `g` was noted. A transaction's snapshot does not list
 * its own among those still in progress: what `g` itself wrote was not committed yet.
 */
function seenBy(g: Stamp, xid: bigint): boolean {
  return xid !== g.xid && sees(g.snap, xid);
}

/** What is noted of a version when the clock went back: where to look in the history. */
export interface ClockBack {
  /**
   * The judged version and its snapshot G, with its number, its snapshot, its `now()` and its
   * clock.
   */
  judged: string;
  g: string;
}

const describeStamp = (stamp: Stamp): string =>
  `seq ${stamp.seq}, xid ${stamp.xid}, foto ${stamp.snap.xmin}:${stamp.snap.xmax}:` +
  `${[...stamp.snap.xip].join(",")}, now() ${stamp.txNow}, reloj ${stamp.clock}`;

/**
 * Whether the server clock went back between G and the judged one, without looking at the clock. G is
 * chosen by the clock (noted before the judged one started). With the clock right, everything G sees
 * finished before the judged one started, so it has a number lower than the judged one's, which receives
 * it after starting; and G's number is also lower. If G has a higher number, or sees finished a
 * transaction with a higher or equal number (the `xmax` of its snapshot is the last finished plus one), G
 * is later than the judged one even though its clock says otherwise: the clock went back. With the clock
 * right it never gives true.
 */
function clockWentBack(g: Stamp, judged: Stamp): boolean {
  return g.xid > judged.xid || g.snap.xmax > judged.xid;
}

/**
 * Whether it was written by a transaction concurrent with the judged one: G does not see it, and that
 * transaction received its number before the judged one. The judged one may have seen it or not, and it
 * may have held the lock of the row when the judged one went through it.
 *
 * The order comes from the numbers, not from a clock: Postgres assigns them one at a time, when the
 * transaction writes or takes a lock for the first time. The queue take takes one row at a time, so it
 * receives its number on taking its own, after having gone through those ahead. A transaction with a
 * higher number took its first lock afterwards, and that of another person's row no earlier: it did not
 * hold it when the take went through it. The number is not compared with the `xmax` of the snapshot: that
 * is the last finished plus one, and a transaction already running can have a higher number (what
 * happened in the load test).
 *
 * Which way it fails: if whoever wrote another person's row had written something else before, their
 * number is smaller than what their lock says, and the watcher does not judge that person even though it
 * could (it does not mark a skip that did happen). That is why the test brings `run_after` forward one
 * query at a time. If the judged take took several rows, it receives its number at the first, and the
 * watcher may judge someone whose row was taken when it went through: a false red, with its history.
 */
function concurrent(version: Stamp, judged: Stamp, g: Stamp): boolean {
  return !seenBy(g, version.xid) && version.xid < judged.xid;
}

/** The last version a snapshot sees (with the own of the transaction `own`, which sees itself). */
function latestSeen<T extends Stamp>(
  versions: readonly T[],
  snap: Snap,
  own?: bigint,
): T | undefined {
  let found: T | undefined;
  for (const version of versions) {
    if (version.xid === own || sees(snap, version.xid)) found = version;
  }
  return found;
}

/** The last committed version when `g` was noted. */
function latestBefore<T extends Stamp>(versions: readonly T[], g: Stamp): T | undefined {
  let found: T | undefined;
  for (const version of versions) {
    if (seenBy(g, version.xid)) found = version;
  }
  return found;
}

/** All the versions of the history, by clock: where the snapshot G is looked for. */
function byClock(history: WatchHistory): Stamp[] {
  return [...history.jobs, ...history.slots, ...history.signals].sort((a, b) =>
    a.clock < b.clock ? -1 : a.clock > b.clock ? 1 : 0,
  );
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list === undefined) out.set(k, [item]);
    else list.push(item);
  }
  return out;
}

// ── The turns of the long query queue ──────────────────────────────────────────────────

export interface TurnSkip {
  /** The version of the take in the history (`seq`). */
  seq: number;
  /** The taken query and its person. */
  jobId: string;
  userId: string;
  /** The people who were waiting and had gone longer without one of theirs being taken. */
  ahead: string[];
}

export interface TurnVerdict {
  /** Foreground takes (refresh ones are not judged here: their order belongs to ADR 0111). */
  claims: number;
  /** Takes without an earlier snapshot (the first of the run): not judged. */
  unjudged: number;
  /** Judged takes in which another person was waiting with a takeable query. */
  withWaiting: number;
  /**
   * Takes of the active one of the signal that went ahead of someone: the exception, counted apart.
   */
  active: number;
  /** People who were not judged in a take because something of theirs changed at the same time. */
  ambiguous: number;
  /** Takes whose snapshot G turned out later than them: the clock went back (`clockWentBack`). */
  clockBack: ClockBack[];
  skips: TurnSkip[];
}

/**
 * Each take of a foreground query, against the text: it is taken by turns between people, and the
 * turn belongs to the person who has gone longest without one of theirs being taken (whoever never
 * had one, first). A person R is ahead of the taken one P if they were waiting (a foreground query of
 * theirs, takeable at the time of the take, which the take saw) and their last take is earlier than
 * P's. Ties are not marked. The take of a query that was the active one of a signal version, written
 * after their previous take and before this one, is the exception.
 */
export function judgeTurns(history: WatchHistory): TurnVerdict {
  const verdict: TurnVerdict = {
    claims: 0,
    unjudged: 0,
    withWaiting: 0,
    active: 0,
    ambiguous: 0,
    clockBack: [],
    skips: [],
  };
  const stamps = byClock(history);
  const byJob = groupBy(history.jobs, (version) => version.jobId);
  const jobsOf = groupBy(
    [...byJob.keys()],
    (jobId) => (byJob.get(jobId) as JobVersion[])[0]?.userId,
  );
  const takes = claimsIn(history.jobs);
  const claimsOf = groupBy(
    history.jobs.filter((version) => takes.has(version)),
    (version) => version.jobId,
  );
  const actives = history.signals
    .filter((version) => version.lastGranted && version.members.length > 0)
    .map((version) => ({ clock: version.clock, jobId: version.members.at(-1) as string }));

  for (const claim of history.jobs) {
    if (!takes.has(claim) || claim.refresh) continue;
    verdict.claims += 1;
    const g = photoBefore(stamps, claim.txNow);
    if (g === undefined) {
      verdict.unjudged += 1;
      continue;
    }
    if (clockWentBack(g, claim)) {
      verdict.clockBack.push({ judged: describeStamp(claim), g: describeStamp(g) });
      continue;
    }
    const own = claim.xid;
    const lastTake = (userId: string): bigint | null => {
      let last: bigint | null = null;
      for (const jobId of jobsOf.get(userId) ?? []) {
        const seen = latestBefore(byJob.get(jobId) ?? [], g);
        const at = seen?.claimedAt ?? null;
        if (at !== null && (last === null || at > last)) last = at;
      }
      return last;
    };
    const mine = lastTake(claim.userId);
    const ahead: string[] = [];
    let waiting = false;
    for (const [userId, jobIds] of jobsOf) {
      if (userId === undefined || userId === claim.userId) continue;
      const versions = jobIds.flatMap((jobId) => byJob.get(jobId) ?? []);
      // Had their turn in this very take.
      if (versions.some((version) => version.xid === own)) continue;
      // Something of theirs was written by a concurrent transaction: it may have been seen or not, or
      // have held the lock of its row when the take skipped it (`skip locked`).
      if (versions.some((version) => concurrent(version, claim, g))) {
        verdict.ambiguous += 1;
        continue;
      }
      const waits = jobIds.some((jobId) => {
        const seen = latestSeen(byJob.get(jobId) ?? [], claim.snap, own);
        return (
          seen !== undefined &&
          !seen.refresh &&
          seenBy(g, seen.xid) &&
          seen.status === "queued" &&
          seen.runAfter <= claim.txNow &&
          (seen.leaseUntil === null || seen.leaseUntil < claim.txNow)
        );
      });
      if (!waits) continue;
      waiting = true;
      const theirs = lastTake(userId);
      if (mine !== null && (theirs === null || theirs < mine)) ahead.push(userId);
    }
    if (waiting) verdict.withWaiting += 1;
    if (ahead.length === 0) continue;
    const before = (claimsOf.get(claim.jobId) ?? []).filter((each) => each.seq < claim.seq).at(-1);
    const since = before?.txNow ?? (byJob.get(claim.jobId) ?? [])[0]?.clock ?? 0n;
    const wasActive = actives.some(
      (each) => each.jobId === claim.jobId && each.clock > since && each.clock < claim.clock,
    );
    if (wasActive) verdict.active += 1;
    else verdict.skips.push({ seq: claim.seq, jobId: claim.jobId, userId: claim.userId, ahead });
  }
  return verdict;
}

/** What is shown of each person in a skip: the versions of each query, at most. */
const EXPLAIN_VERSIONS = 30;

/**
 * What the watcher saw in a turn skip, for the assertion message: that way a red brings its history.
 * The take and its snapshot G; of who took and of those waiting, each query from the last version G
 * sees until shortly after the take; the takes of other transactions at the same time; and the
 * surrounding signal. The times, in milliseconds since the take's `now()`. `G` and `T` say whether G
 * and the take's snapshot saw the version.
 */
export function explainTurnSkip(history: WatchHistory, skip: TurnSkip): string {
  const claim = history.jobs.find((version) => version.seq === skip.seq);
  if (claim === undefined) return `salto de la toma ${skip.seq}: no está en el historial`;
  const g = photoBefore(byClock(history), claim.txNow);
  const ms = (value: bigint | null) =>
    value === null ? "-" : (Number(value - claim.txNow) / 1000).toFixed(3);
  const photo = (snap: Snap) => `${snap.xmin}:${snap.xmax}:${[...snap.xip].join(",")}`;
  const seen = (xid: bigint) =>
    `${g !== undefined && seenBy(g, xid) ? "G" : "-"}${xid === claim.xid || sees(claim.snap, xid) ? "T" : "-"}`;
  const until = claim.clock + 2_000_000n;
  const lines = [
    `salto: toma ${claim.seq} de ${skip.jobId} (persona ${skip.userId}), xid ${claim.xid}, ` +
      `foto ${photo(claim.snap)}, reloj ${ms(claim.clock)}`,
    g === undefined
      ? "  G: ninguna"
      : `  G: ${g.seq}, xid ${g.xid}, foto ${photo(g.snap)}, reloj ${ms(g.clock)}`,
  ];
  const byJob = groupBy(history.jobs, (version) => version.jobId);
  for (const userId of [skip.userId, ...skip.ahead]) {
    lines.push(`  ${userId === skip.userId ? "tomó" : "esperaba"} ${userId}:`);
    for (const [jobId, versions] of byJob) {
      if (versions[0]?.userId !== userId) continue;
      const sorted = [...versions].sort((a, b) => a.seq - b.seq);
      const base = g === undefined ? undefined : latestBefore(sorted, g);
      const shown = sorted
        .filter(
          (version) => (base === undefined || version.seq >= base.seq) && version.clock <= until,
        )
        .slice(-EXPLAIN_VERSIONS);
      for (const version of shown) {
        lines.push(
          `    ${jobId} ${version.seq} ${version.status}${version.refresh ? " refresco" : ""} ` +
            `xid ${version.xid} ${seen(version.xid)} inicio ${ms(version.txNow)} reloj ${ms(version.clock)} ` +
            `run_after ${ms(version.runAfter)} vence ${ms(version.leaseUntil)} toma ${ms(version.claimedAt)}`,
        );
      }
    }
  }
  // The takes of other transactions at the same time (`concurrent`): one with a lock on the query of
  // whoever was waiting makes the take skip it.
  const takes = claimsIn(history.jobs);
  const others = history.jobs
    .filter(
      (version) =>
        takes.has(version) &&
        version.xid !== claim.xid &&
        (g === undefined || concurrent(version, claim, g)),
    )
    .slice(-EXPLAIN_VERSIONS);
  for (const version of others) {
    lines.push(
      `  toma a la vez: ${version.jobId} (persona ${version.userId}) ${version.seq} xid ${version.xid} ` +
        `${seen(version.xid)} inicio ${ms(version.txNow)} reloj ${ms(version.clock)}`,
    );
  }
  const from = claim.txNow - 5_000_000n;
  const signals = history.signals
    .filter((version) => version.clock >= from && version.clock <= until)
    .slice(-EXPLAIN_VERSIONS);
  for (const version of signals) {
    lines.push(
      `  señal ${version.family} ${version.seq} xid ${version.xid} ${seen(version.xid)} ` +
        `reloj ${ms(version.clock)} last_granted ${version.lastGranted} [${version.members.join(",")}]`,
    );
  }
  return lines.join("\n");
}

/**
 * The takes: the in-progress versions that changed `claimed_at`. Only the take writes it, always greater
 * than the previous one of the same query: almost always it is the `now()` of its transaction, and 1 µs
 * after the previous one if two takes started in the same microsecond. Everything else that writes a
 * query in progress (the renewal of the take, the slot, the job) leaves it the same.
 */
function claimsIn(jobs: readonly JobVersion[]): Set<JobVersion> {
  const takes = new Set<JobVersion>();
  for (const versions of groupBy(jobs, (version) => version.jobId).values()) {
    let previous: bigint | null = null;
    for (const version of [...versions].sort((a, b) => a.seq - b.seq)) {
      if (
        version.status === "running" &&
        version.claimedAt !== null &&
        version.claimedAt !== previous
      ) {
        takes.add(version);
      }
      previous = version.claimedAt;
    }
  }
  return takes;
}

// ── The order of a connection's queue ──────────────────────────────────────────────────

/** Microseconds to whole milliseconds: the precision with which the distribution reads arrival. */
const millis = (micros: bigint): bigint => micros / 1000n;

export interface SeatSkip {
  slotId: string;
  connectionId: string;
  userId: string;
  /** How many were certainly ahead, and how many slots there were at most. */
  ahead: number;
  free: number;
}

export interface SeatVerdict {
  /** Foreground slots delivered: those that are judged. */
  given: number;
  /**
   * Slots delivered, foreground or background, by a transaction that did not read the signal: the
   * step always reads it before distributing, so there should be none.
   */
  unversioned: number;
  unjudged: number;
  /** Deliveries judged with someone waiting in the connection's direct queue. */
  withWaiting: number;
  /**
   * Deliveries judged to whoever certainly had fewer slots there than someone who had been waiting
   * longer: the distribution went by the person's fewer slots and not by arrival. The test asks for
   * it greater than zero where it builds that case, to know the path was walked.
   */
  byFewer: number;
  /**
   * Deliveries whose snapshot G turned out later than them: the clock went back (`clockWentBack`).
   */
  clockBack: ClockBack[];
  skips: SeatSkip[];
}

/**
 * Each slot delivered, against P4(a): with `free` free slots, they are received by the first `free` in
 * order of fewer slots of their person in the connection and, if they tie, of arrival; each slot a
 * person receives adds one to them, and nobody passes their caps (the person across all their
 * connections, the person in the connection, P2 and P4(b)). A delivery is marked if at least `free` of
 * those waiting were certainly ahead of whoever received it and could certainly take it. "Certainly"
 * counts with what may have changed at the same time: a slot released at the same time counts as taken
 * for the others' caps and as free for `free`; whoever arrived at the queue at the same time does not
 * count. The seat of the active one of the signal is not counted: it can only leave fewer slots for the
 * others.
 *
 * Whoever arrives and gets in without having waited (without a row in the queue) arrives after all
 * those waiting. A long query arrives when it was asked. Arrival is compared in milliseconds, the
 * precision with which the distribution reads it (a JavaScript date): two arrivals of the same
 * millisecond are simultaneous and are not judged against each other. Background is not judged here
 * (its caps are watched by the connection's peak).
 *
 * It also counts the slots delivered, of any ground, by whoever did not read the signal in the same
 * transaction (`unversioned`): without reading it, the distribution could not count the seat of the
 * active one.
 */
export function judgeSeats(history: WatchHistory): SeatVerdict {
  const verdict: SeatVerdict = {
    given: 0,
    unversioned: 0,
    unjudged: 0,
    withWaiting: 0,
    byFewer: 0,
    clockBack: [],
    skips: [],
  };
  const stamps = [...history.jobs, ...history.slots, ...history.signals].sort((a, b) =>
    a.clock < b.clock ? -1 : a.clock > b.clock ? 1 : 0,
  );
  const jobIds = new Set(history.jobs.map((version) => version.jobId));
  const bySlot = groupBy(history.slots, (version) => version.slotId);
  const previous = new Map<SlotVersion, SlotVersion | undefined>();
  for (const versions of bySlot.values()) {
    for (const [i, version] of versions.entries()) previous.set(version, versions[i - 1]);
  }

  for (const given of history.slots) {
    const before = previous.get(given);
    const isGrant =
      given.op !== "D" &&
      given.state === "running" &&
      (before === undefined || before.op === "D" || before.state === "waiting");
    if (!isGrant) continue;
    if (given.seen === null) verdict.unversioned += 1;
    if (given.background) continue;
    verdict.given += 1;
    const g = photoBefore(stamps, given.txNow);
    if (g === undefined) {
      verdict.unjudged += 1;
      continue;
    }
    if (clockWentBack(g, given)) {
      verdict.clockBack.push({ judged: describeStamp(given), g: describeStamp(g) });
      continue;
    }
    const own = given.xid;
    const now = given.txNow;
    const cap = given.maxConcurrent;
    const share = cap >= 3 ? cap - 1 : cap;
    const perPerson = given.maxPerPerson;
    // What whoever delivered could have seen: what the trigger's snapshot sees, and what G saw if
    // something changed at the same time.
    const runningNow = (version: SlotVersion | undefined) =>
      version !== undefined &&
      version.op !== "D" &&
      version.state === "running" &&
      version.expiresAt > now;
    const waitingNow = (version: SlotVersion | undefined) =>
      version !== undefined &&
      version.op !== "D" &&
      version.state === "waiting" &&
      !version.background &&
      version.connectionId === given.connectionId &&
      version.expiresAt > now;
    const lower: SlotVersion[] = [];
    const upper: SlotVersion[] = [];
    const waiters: SlotVersion[] = [];
    for (const [slotId, versions] of bySlot) {
      if (slotId === given.slotId) continue;
      const late = latestSeen(versions, given.snap, own);
      if (late === undefined) continue;
      const changedMeanwhile = late.xid !== own && !seenBy(g, late.xid);
      const early = changedMeanwhile ? latestBefore(versions, g) : late;
      if (runningNow(late) && runningNow(early)) lower.push(late);
      if (runningNow(late)) upper.push(late);
      else if (early !== undefined && runningNow(early)) upper.push(early);
      // Whoever waits renews their row each time they look: what matters (that they wait, since
      // when) does not change. If they were already waiting without expiring in G, they were also
      // waiting when it was distributed.
      if (waitingNow(late) && waitingNow(early)) waiters.push(late);
    }
    if (waiters.length === 0) continue;
    verdict.withWaiting += 1;
    const here = (list: readonly SlotVersion[], userId: string) =>
      list.filter(
        (slot) =>
          slot.connectionId === given.connectionId && slot.userId === userId && !slot.background,
      ).length;
    const total = (list: readonly SlotVersion[], userId: string) =>
      list.filter((slot) => slot.userId === userId && !slot.background).length;
    const free = cap - lower.filter((slot) => slot.connectionId === given.connectionId).length;
    const mineHere = here(lower, given.userId);
    // Whoever gets in without having waited arrives behind all; whoever was waiting, when they
    // arrived at the queue; a long query, when it was asked.
    const arrived =
      before?.state === "waiting" && before.op !== "D"
        ? given.createdAt
        : jobIds.has(given.slotId)
          ? given.createdAt
          : null;
    // By fewer slots and not by arrival: someone of another person had been waiting longer, with
    // certainly more slots there than whoever received had at most.
    const mineUpper = here(upper, given.userId);
    if (
      arrived !== null &&
      waiters.some(
        (slot) =>
          slot.userId !== given.userId &&
          millis(slot.createdAt) < millis(arrived) &&
          here(lower, slot.userId) > mineUpper,
      )
    ) {
      verdict.byFewer += 1;
    }
    let ahead = 0;
    for (const [userId, theirs] of groupBy(waiters, (slot) => slot.userId)) {
      if (userId === given.userId) continue;
      theirs.sort((a, b) =>
        a.createdAt < b.createdAt
          ? -1
          : a.createdAt > b.createdAt
            ? 1
            : a.slotId < b.slotId
              ? -1
              : 1,
      );
      const hereUpper = here(upper, userId);
      const totalUpper = total(upper, userId);
      for (const [k, slot] of theirs.entries()) {
        const able = hereUpper + k < share && totalUpper + k < perPerson;
        if (!able) break;
        const rank = hereUpper + k;
        const first =
          rank < mineHere ||
          (rank === mineHere && (arrived === null || millis(slot.createdAt) < millis(arrived)));
        if (!first) break;
        ahead += 1;
      }
    }
    if (ahead >= free) {
      verdict.skips.push({
        slotId: given.slotId,
        connectionId: given.connectionId,
        userId: given.userId,
        ahead,
        free,
      });
    }
  }
  return verdict;
}

// ── Reading the history ────────────────────────────────────────────────────────────────

const micros = (column: string) => `(extract(epoch from ${column}) * 1000000)::bigint::text`;

export async function readWatch(db: Database): Promise<WatchHistory> {
  const stamp = `seq::int as seq, xid::text as xid, snap::text as snap, ${micros("tx_now")} as tx_now, ${micros("clock")} as clock`;
  type StampRow = { seq: number; xid: string; snap: string; tx_now: string; clock: string };
  const toStamp = (row: StampRow): Stamp => ({
    seq: row.seq,
    xid: BigInt(row.xid),
    snap: parseSnap(row.snap),
    txNow: BigInt(row.tx_now),
    clock: BigInt(row.clock),
  });
  const big = (value: string | null) => (value === null ? null : BigInt(value));
  const jobs = await db.execute<
    StampRow & {
      job_id: string;
      user_id: string;
      connection_id: string;
      refresh: boolean;
      status: string;
      run_after: string;
      lease_until: string | null;
      claimed_at: string | null;
    }
  >(
    sql.raw(`select ${stamp}, job_id, user_id, connection_id, refresh, status,
      ${micros("run_after")} as run_after, ${micros("lease_until")} as lease_until,
      ${micros("claimed_at")} as claimed_at
      from zz_watch_job order by seq`),
  );
  const slots = await db.execute<
    StampRow & {
      op: "I" | "U" | "D";
      slot_id: string;
      connection_id: string;
      user_id: string;
      background: boolean;
      state: string;
      created_at: string;
      expires_at: string;
      max_concurrent: number;
      max_per_person: number;
      seen: string | null;
    }
  >(
    sql.raw(`select ${stamp}, op, slot_id, connection_id, user_id, background, state,
      ${micros("created_at")} as created_at, ${micros("expires_at")} as expires_at,
      max_concurrent, max_per_person, seen
      from zz_watch_slot order by seq`),
  );
  const signals = await db.execute<
    StampRow & { family: string; members: string[]; last_granted: boolean }
  >(
    sql.raw(`select ${stamp}, family, members::text[] as members, last_granted
      from zz_watch_signal order by seq`),
  );
  return {
    jobs: jobs.rows.map((row) => ({
      ...toStamp(row),
      jobId: row.job_id,
      userId: row.user_id,
      connectionId: row.connection_id,
      refresh: row.refresh,
      status: row.status,
      runAfter: BigInt(row.run_after),
      leaseUntil: big(row.lease_until),
      claimedAt: big(row.claimed_at),
    })),
    slots: slots.rows.map((row) => ({
      ...toStamp(row),
      op: row.op,
      slotId: row.slot_id,
      connectionId: row.connection_id,
      userId: row.user_id,
      background: row.background,
      state: row.state,
      createdAt: BigInt(row.created_at),
      expiresAt: BigInt(row.expires_at),
      maxConcurrent: row.max_concurrent,
      maxPerPerson: row.max_per_person,
      seen: row.seen,
    })),
    signals: signals.rows.map((row) => ({
      ...toStamp(row),
      family: row.family,
      members: row.members,
      lastGranted: row.last_granted,
    })),
  };
}

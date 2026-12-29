/**
 * The signal of the long query queue (ADR 0118, second round).
 *
 * The rule: the slots long queries hold are never more than those that are going to run before the next
 * chance (the task call, or a local runner in server mode). That is why at most one per family in the
 * whole installation holds a slot: the active one of the signal.
 *
 * The signal is a row per family (`query_job_signal`) with a short list, in the order of the taking:
 * one query per connection, the first of that connection whose person is not at their cap, up to the
 * first one that has a slot in its connection. A background one without a slot only represents the
 * background of its connection: if a foreground one of the same connection comes afterwards, it goes
 * too. Those in front had no slot on writing it (their connection full or, for a background one, the
 * background half taken: `noRoom`); if they have one afterwards, they become the active one (see
 * `signalSeats` in `query-slots.ts`). That way a query without a slot does not hold back those of other
 * connections, and one that has been waiting long on a full connection holds the slot that is freed in
 * it.
 *
 * The active one does not always hold (D3, approved in the second round):
 * - Foreground holds and is honored: while it is still pending and with a slot, whoever writes the list
 *   again leaves it at the head, and the next taking tries it first. Whoever arrives later waits at
 *   most one call behind it (the exception to the order of ADR 0114 that 0118 writes).
 * - A refresh holds only if its connection was seen full while it was still on the list (`granted`):
 *   one that has a slot and does not run is because foreground goes first (ADR 0111), and holding the
 *   slot for it left its connection closed for nothing. Foreground with a slot that arrives ahead takes
 *   it off the list, and with that it loses what was granted.
 *
 * Who writes it, always with `writeSignal`:
 * - whoever is going to run (`refreshSignal`): the task call on starting and the call or the runner as
 *   soon as it decided its attempts. Only they renew the validity (`renewed_at`);
 * - whoever asks for a long query, in the same transaction as the request and as the last thing before
 *   committing. It changes the list (a foreground one that arrives goes ahead of a refresh, ADR 0111),
 *   not the clock.
 *
 * Locks: person → connection → query → slot → signal. Whoever has the signal only reads and writes it,
 * without waiting for any other lock. The last one on the list, if it has a slot on being written, only
 * counts (`last_granted`) if whoever writes has its connection taken: that way no step of that
 * connection shares out the slot with an old signal while the new one is being written.
 */
import {
  connection,
  type Database,
  type DatabaseExecutor,
  type QuerySignalFamily,
  queryJob,
  queryJobSignal,
} from "@mixto/db";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  max,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core";
import {
  isLockTimeout,
  LOCK_WAIT_MS,
  looksFull,
  type PlanSeat,
  planSeats,
  readSignal,
  readStates,
  SLOT_ISOLATION,
  type SlotPolicy,
  setLockTimeout,
  signalActive,
  slotPolicyFor,
} from "./query-slots";

/** How long, at most, whoever is going to run waits for the lock of the signal row. */
export const SIGNAL_LOCK_WAIT_MS = 5000;

/**
 * How many candidates, at most, whoever calculates the list looks at (in the order of the taking).
 */
export const SIGNAL_CANDIDATES = 1000;

/**
 * What separates one family from the other: whether the connector of the connection launches jobs
 * or not.
 */
export function familyFilter(
  connectorId: AnyPgColumn,
  family: QuerySignalFamily,
  asyncConnectorIds: readonly string[],
): SQL | undefined {
  if (family === "async") return inArray(connectorId, [...asyncConnectorIds]);
  return asyncConnectorIds.length === 0
    ? undefined
    : notInArray(connectorId, [...asyncConnectorIds]);
}

/**
 * The order of the taking (ADR 0114 and 0111), the same for taking (`claim`) and for writing the
 * signal: foreground before refreshes; by turns between people (the oldest job of each one, then the
 * second...); inside a turn, first the person who has gone longest without one of theirs being taken;
 * then the nearest retry and the number. The expressions name `query_job`.
 */
export function takeOrder(
  exec: DatabaseExecutor,
  family: QuerySignalFamily,
  asyncConnectorIds: readonly string[],
): SQL[] {
  const served = alias(queryJob, "served");
  const servedConnection = alias(connection, "served_connection");
  const lastClaimed = exec
    .select({ at: max(served.claimedAt) })
    .from(served)
    .innerJoin(servedConnection, eq(servedConnection.id, served.connectionId))
    .where(
      and(
        eq(served.userId, queryJob.userId),
        isNotNull(served.claimedAt),
        familyFilter(servedConnection.connectorId, family, asyncConnectorIds),
      ),
    );
  return [
    sql`(${queryJob.refreshKey} is not null)`,
    sql`row_number() over (partition by ${queryJob.userId}, (${queryJob.refreshKey} is not null) order by ${queryJob.runAfter}, ${queryJob.id})`,
    sql`(${lastClaimed}) asc nulls first`,
    sql`${queryJob.runAfter} asc`,
    sql`${queryJob.id} asc`,
  ];
}

export interface SignalInput {
  family: QuerySignalFamily;
  /** The installation policy: that of each connection is lowered with its cap. */
  install: SlotPolicy;
  asyncConnectorIds: readonly string[];
  /** The newest request version this instance can read (`QUERY_JOB_REQUEST_VERSION`). */
  requestVersion: number;
}

/**
 * The active one of a just calculated list, with its last taking as whoever calculated it saw it
 * (`claimedMicros`): whoever runs prefers it only while nobody takes it again.
 */
export interface SignalActive {
  id: string;
  connectionId: string;
  claimedMicros: string | null;
}

/**
 * The calculated list: its queries in order, and the last one if it has a slot on its connection.
 */
export interface SignalList {
  members: string[];
  active: SignalActive | null;
  /**
   * Those of the list that had no slot because of their connection (full, or with its background
   * full).
   */
  full: ReadonlySet<string>;
  /** Those of the list that are refreshes. */
  refresh: ReadonlySet<string>;
}

/** What matters of the previous list for writing the new one. */
export interface PreviousSignal {
  /**
   * The previous active one if it is foreground: it is honored. While it is still pending and with a
   * slot, the new list leaves it at the head and whoever arrived later goes behind.
   */
  honored: string | null;
  /**
   * Those that went ahead of the honored one: if their connection is freed, they can still be the
   * active one.
   */
  before: ReadonlySet<string>;
  /** The granted refreshes of the previous list: they stay so while they are still on the list. */
  granted: ReadonlySet<string>;
}

export const NO_PREVIOUS: PreviousSignal = {
  honored: null,
  before: new Set(),
  granted: new Set(),
};

interface Candidate {
  id: string;
  /**
   * Its last taking (`claimed_at`) in microseconds, as exact text; `null` if it was never taken.
   */
  claimedMicros: string | null;
  userId: string;
  connectionId: string;
  createdAt: Date;
  queryMax: number | null;
  background: boolean;
  refresh: boolean;
}

/**
 * The pending ones of the family in the order of the taking; with `only`, only those. Pending is
 * the same as for the step (`SignalMember.pending`): queued, or taken by a call that is still
 * asking for its slot.
 */
function pendingCandidates(
  exec: DatabaseExecutor,
  input: SignalInput,
  only?: readonly string[],
): Promise<Candidate[]> {
  return exec
    .select({
      id: queryJob.id,
      claimedMicros: sql<
        string | null
      >`(extract(epoch from ${queryJob.claimedAt}) * 1000000)::bigint::text`,
      userId: queryJob.userId,
      connectionId: queryJob.connectionId,
      createdAt: queryJob.createdAt,
      queryMax: connection.queryMaxConcurrent,
      background: sql<boolean>`(${queryJob.refreshKey} is not null or ${queryJob.origin} = 'prewarm')`,
      refresh: sql<boolean>`(${queryJob.refreshKey} is not null)`,
    })
    .from(queryJob)
    .innerJoin(connection, eq(connection.id, queryJob.connectionId))
    .where(
      and(
        sql`${queryJob.cancelRequestedAt} is null`,
        or(
          and(
            eq(queryJob.status, "queued"),
            or(sql`${queryJob.leaseUntil} is null`, sql`${queryJob.leaseUntil} < now()`),
          ),
          // Taken by a call that is still asking for its slot: it stays on the list. If it came
          // off, in that while its connection stopped holding the slot for it and whoever waits in
          // the direct queue took it away (ADR 0118, second round).
          and(
            eq(queryJob.status, "running"),
            isNull(queryJob.slotId),
            isNull(queryJob.ticket),
            sql`${queryJob.leaseUntil} >= now()`,
          ),
        ),
        sql`${queryJob.requestVersion} <= ${input.requestVersion}`,
        familyFilter(connection.connectorId, input.family, input.asyncConnectorIds),
        only === undefined ? undefined : inArray(queryJob.id, [...only]),
      ),
    )
    .orderBy(...takeOrder(exec, input.family, input.asyncConnectorIds))
    .limit(SIGNAL_CANDIDATES);
}

/**
 * Walks the candidates, one per connection: it skips the query whose person is at their cap (the next
 * one of that connection can represent it), notes the one that has no slot and goes on, and stops at
 * the first one that has a slot (`planSeats`, the same function as the sharing, with those waiting in
 * the direct queue of its connection). A background one without a slot only represents the background
 * of its connection: if a foreground one of the same connection comes afterwards, it is also looked
 * at, and the list may carry both.
 */
async function walk(
  exec: DatabaseExecutor,
  input: SignalInput,
  candidates: readonly Candidate[],
): Promise<SignalList> {
  // Only the first of each person on each connection, of each plane, matters: if that one cannot,
  // their other ones there cannot either.
  const seen = new Set<string>();
  const firsts = candidates.filter((job) => {
    const key = `${job.connectionId}/${job.userId}/${job.background}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const states = await readStates(
    exec,
    [...new Set(firsts.map((job) => job.connectionId))],
    [...new Set(firsts.map((job) => job.userId))],
  );
  const members: string[] = [];
  const full = new Set<string>();
  const refresh = new Set<string>();
  // A foreground one without a slot because of its connection represents it whole: if it cannot, none
  // there can. A background one only represents the background (second round review): it may have no
  // slot because of the background half, with free slots for foreground, and covering the foreground
  // one of its connection left it without holding the slot that is freed.
  const represented = new Set<string>();
  const backgroundRepresented = new Set<string>();
  for (const job of firsts) {
    if (represented.has(job.connectionId)) continue;
    if (job.background && backgroundRepresented.has(job.connectionId)) continue;
    const state = states.get(job.connectionId);
    if (state === undefined) continue;
    const policy = slotPolicyFor(input.install, job.queryMax);
    const me: PlanSeat = {
      id: job.id,
      userId: job.userId,
      background: job.background,
      createdAt: job.createdAt.getTime(),
      kind: "turn",
    };
    const plan = planSeats({
      maxConcurrent: policy.maxConcurrent,
      maxPerPerson: policy.maxPerPerson ?? policy.maxConcurrent,
      connectionId: job.connectionId,
      running: state.running,
      held: state.held,
      seats: [
        ...state.waiting.map(
          (row): PlanSeat => ({
            id: row.id,
            userId: row.userId,
            background: row.background,
            createdAt: row.createdAt.getTime(),
            kind: "direct",
          }),
        ),
        me,
      ],
    });
    if (plan.seated.includes(me)) {
      members.push(job.id);
      if (job.refresh) refresh.add(job.id);
      const active = {
        id: job.id,
        connectionId: job.connectionId,
        claimedMicros: job.claimedMicros,
      };
      return { members, active, full, refresh };
    }
    // Its person is at their cap: it does not represent its connection, and the next one there can.
    if ((plan.blockOf(me) ?? plan.waitOf(me)) === "person") continue;
    members.push(job.id);
    full.add(job.id);
    if (job.refresh) refresh.add(job.id);
    (job.background ? backgroundRepresented : represented).add(job.connectionId);
  }
  return { members, active: null, full, refresh };
}

/**
 * Calculates the list of a family, without locks, in the order of the taking (`walk`). If the previous
 * list had a foreground active one that is still pending and with a slot, it is honored: the new list
 * only looks at those that went ahead of it (in case its connection was freed) and at it. Whoever
 * arrived later waits for it to run. If it no longer can (it runs, was closed, lost its slot), the
 * list is calculated again.
 */
export async function computeSignal(
  exec: DatabaseExecutor,
  input: SignalInput,
  previous: PreviousSignal = NO_PREVIOUS,
): Promise<SignalList> {
  if (previous.honored !== null) {
    const kept = [...previous.before, previous.honored];
    const honored = await walk(exec, input, await pendingCandidates(exec, input, kept));
    if (honored.active !== null) return honored;
  }
  return walk(exec, input, await pendingCandidates(exec, input));
}

/** The previous list of a family, read as the step sees it. */
export async function previousSignal(
  exec: DatabaseExecutor,
  family: QuerySignalFamily,
): Promise<PreviousSignal & { version: number }> {
  const rows = (await readSignal(exec, { record: false })).filter(
    (member) => member.family === family,
  );
  const version = rows[0]?.version ?? 0;
  const active = signalActive(rows, looksFull);
  const listed = rows.filter((member) => member.id !== null && member.valid);
  const honored = active !== null && !active.refresh ? active.id : null;
  return {
    version,
    honored,
    before:
      honored === null || active === null
        ? new Set()
        : new Set(
            listed.flatMap((member) =>
              member.id !== null && (member.ord ?? 0) < (active.ord ?? 0) ? [member.id] : [],
            ),
          ),
    granted: new Set(
      listed.flatMap((member) => (member.granted && member.id !== null ? [member.id] : [])),
    ),
  };
}

/**
 * Takes the connection row without waiting more than a stretch. False if it was not released in
 * time.
 */
async function tryLockConnection(exec: DatabaseExecutor, connectionId: string): Promise<boolean> {
  try {
    // A savepoint: if the lock is not released in the stretch, only this is undone.
    return await exec.transaction(async (inner) => {
      await setLockTimeout(inner, LOCK_WAIT_MS);
      const [row] = await inner
        .select({ id: connection.id })
        .from(connection)
        .where(eq(connection.id, connectionId))
        .for("no key update");
      return row !== undefined;
    });
  } catch (error) {
    if (isLockTimeout(error)) return false;
    throw error;
  }
}

export interface SignalWrite extends SignalInput {
  /** Connections whose lock whoever writes already has (whoever asks for a refresh has theirs). */
  held?: ReadonlySet<string> | undefined;
  /** Whoever writes may take the connection lock of the last one (only whoever is going to run). */
  lockConnection: boolean;
  /** Renews the validity: only whoever is going to run. */
  renew: boolean;
  /**
   * The queries whoever writes tried and found no slot on their connection: a refresh among these
   * that stays on the list is left granted, even if its connection was freed by the time of
   * writing.
   */
  attempted?: ReadonlySet<string> | undefined;
}

export interface SignalWritten {
  members: string[];
  active: SignalActive | null;
  version: number;
  /**
   * The last one on the list counts (it has a slot and whoever wrote had its connection, or it had no
   * slot).
   */
  lastGranted: boolean;
  /** The granted refreshes of the list. */
  granted: string[];
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * Writes the signal of a family inside the caller's transaction. It calculates the list without
 * locks, takes (if it can) the connection of the last one, and takes the signal row as the last
 * lock. If another wrote it meanwhile, it calculates it again with the row already taken: the last
 * one to write sees what the previous ones left (`read committed`).
 *
 * The family row is created, the first time, only after the connection (ADR 0118, "The order
 * of the locks"): a new row holds whoever wants to insert it until it is committed, and with it inserted
 * before, whoever runs waited for the connection of the active one while holding the signal, while
 * the request of a refresh waited for the signal with that connection taken.
 */
export async function writeSignal(
  exec: DatabaseExecutor,
  input: SignalWrite,
): Promise<SignalWritten> {
  const before = await previousSignal(exec, input.family);
  let previous: PreviousSignal = before;
  let list = await computeSignal(exec, input, previous);
  const held = new Set(input.held ?? []);
  if (list.active !== null && !held.has(list.active.connectionId) && input.lockConnection) {
    if (await tryLockConnection(exec, list.active.connectionId)) {
      held.add(list.active.connectionId);
    }
  }
  if (input.lockConnection) await setLockTimeout(exec, SIGNAL_LOCK_WAIT_MS);
  await exec.insert(queryJobSignal).values({ family: input.family }).onConflictDoNothing();
  const [locked] = await exec
    .select({
      version: queryJobSignal.version,
      members: queryJobSignal.members,
      granted: queryJobSignal.granted,
      lastGranted: queryJobSignal.lastGranted,
    })
    .from(queryJobSignal)
    .where(eq(queryJobSignal.family, input.family))
    .for("update");
  if (locked === undefined) throw new Error("The query job signal row is missing");
  if (locked.version !== before.version) {
    previous = await previousSignal(exec, input.family);
    list = await computeSignal(exec, input, previous);
  }
  const last = list.members[list.members.length - 1];
  const lastGranted =
    list.active === null ||
    held.has(list.active.connectionId) ||
    (locked.lastGranted && last !== undefined && locked.members.at(-1) === last);
  // A refresh is granted if its connection was seen full while it was still on the list: on writing
  // this one, in an attempt of whoever writes, or before (what was granted of the previous one, if
  // it is still on it).
  const attempted = input.attempted ?? new Set<string>();
  const granted = list.members.filter(
    (id) =>
      list.refresh.has(id) && (list.full.has(id) || attempted.has(id) || previous.granted.has(id)),
  );
  const changed =
    !sameList(locked.members, list.members) ||
    !sameList(locked.granted, granted) ||
    locked.lastGranted !== lastGranted;
  let version = locked.version;
  if (changed || input.renew) {
    const [written] = await exec
      .update(queryJobSignal)
      .set({
        members: list.members,
        granted,
        lastGranted,
        ...(changed ? { version: sql`${queryJobSignal.version} + 1`, writtenAt: sql`now()` } : {}),
        ...(input.renew ? { renewedAt: sql`now()` } : {}),
      })
      .where(eq(queryJobSignal.family, input.family))
      .returning({ version: queryJobSignal.version });
    version = written?.version ?? version;
  }
  return { members: list.members, active: list.active, version, lastGranted, granted };
}

/**
 * The active one of a just written signal as whoever reads it sees it (`signalActive`): the last one
 * on the list only counts with `last_granted`. Without that, `null`: nobody holds a slot for it.
 */
export function countedActive(written: SignalWritten): SignalActive | null {
  const { active } = written;
  if (active === null) return null;
  if (written.members.at(-1) === active.id && !written.lastGranted) return null;
  return active;
}

/**
 * What whoever is going to run does: in their own transaction, writes and renews the signal of a
 * family, with the lock of the connection of the last one. Returns the list, to try the active one
 * first.
 */
export async function refreshSignal(
  db: Database,
  input: SignalInput & { attempted?: ReadonlySet<string> | undefined },
): Promise<SignalWritten> {
  return db.transaction(
    (tx: DatabaseExecutor) => writeSignal(tx, { ...input, lockConnection: true, renew: true }),
    SLOT_ISOLATION,
  );
}

/**
 * What whoever asked for a long query does, after committing it and without their person lock (ADR
 * 0118, second round, "The request and the signal"): in their own transaction, writes the signal of a
 * family with the wait of whoever runs. It changes the list, not the clock. If it is not written,
 * nothing is lost: each write builds the whole list from the queue, and the next one includes it.
 */
export async function requestSignal(db: Database, input: SignalInput): Promise<SignalWritten> {
  return db.transaction(async (tx: DatabaseExecutor) => {
    await setLockTimeout(tx, SIGNAL_LOCK_WAIT_MS);
    return writeSignal(tx, { ...input, lockConnection: false, renew: false });
  }, SLOT_ISOLATION);
}

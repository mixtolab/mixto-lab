/**
 * The world of the load test (task 24 of F1, ADR 0114): what the test and the instances it launches
 * share. They are test pieces and are not imported from the app.
 *
 * An "instance" is a real Node process with its own pool of connections to the same database. What
 * the test and the instances say to each other goes through database tables (`zz_load_*`): nothing
 * depends on how long a process takes to answer, only on what is already written.
 *
 * The gate: a query whose text ends in `limit 7`, `8` or `9` is held at the source until the test
 * opens the gate of that number. It is what makes a query "heavy" without measuring time: it weighs
 * what the test decides, for the time the test decides.
 */
import { randomBytes } from "node:crypto";
import { type AnyConnector, createConnectorRegistry } from "@mixto/connectors";
import {
  createMemoryInlineConnector,
  createSampleSource,
  createTestContext,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
} from "@mixto/connectors/testing";
import { createLogger, createSecretBox, secretKeyringFrom } from "@mixto/core";
import type { Database } from "@mixto/db";
import { createDiskFileStore } from "@mixto/platform";
import { sql } from "drizzle-orm";
import type { QueryJobDeps } from "../../src/server/query-jobs";
import { fingerprintKey } from "../../src/server/query-run";
import { SIGNAL_SEEN_SETTING, type SlotPolicy } from "../../src/server/query-slots";
import { STORED_SECRETS_PURPOSE } from "../../src/server/secrets";

export const GATE_NUMBERS = { heavy: 7, person: 8, kill: 9, hold: 10, free: 11, one: 12 } as const;
export type GateName = keyof typeof GATE_NUMBERS;

export const LOAD_SAMPLE_PORT = 7000;

/**
 * How many work the long query queue in each instance, with consecutive calls. The test uses it to
 * occupy them all (`e2e/carga/instance.ts`).
 */
export const WORKERS_PER_INSTANCE = 2;

/** A person's query: the one that is held carries its gate number. */
export function loadQuery(gate: GateName | null): string {
  const base = "select * from `tienda`.`clientes`";
  return gate === null ? base : `${base} limit ${GATE_NUMBERS[gate]}`;
}

const GATE_OF = new Map<number, GateName>(
  (Object.entries(GATE_NUMBERS) as [GateName, number][]).map(([name, n]) => [n, name]),
);

/** A secret box key for the test: the same in the test and in its instances. */
export function newBoxKey(): string {
  return `k1:${randomBytes(32).toString("base64")}`;
}

export interface WorldOptions {
  db: Database;
  filesDir: string;
  boxKey: string;
  concurrency: SlotPolicy;
  maxJobsPerPerson: number;
}

/**
 * The history of the P4 watcher (`vigilante.ts`): each version of each long query, of each slot and
 * of the signal, with the transaction that wrote it (`pg_current_xact_id`), what that transaction
 * saw of the others (`pg_current_snapshot`), its start time (`now()`) and the clock time on noting
 * it (`clock_timestamp()`). The triggers only add rows: they do not read other tables or take locks,
 * so they do not change the order of anything they watch.
 */
const WATCH_STATEMENTS = [
  `create table if not exists zz_watch_job (
     seq bigserial primary key, job_id uuid not null, user_id uuid not null,
     connection_id uuid not null, refresh boolean not null, status text not null,
     run_after timestamptz not null, lease_until timestamptz, claimed_at timestamptz,
     xid xid8 not null, snap pg_snapshot not null, tx_now timestamptz not null,
     clock timestamptz not null)`,
  `create table if not exists zz_watch_slot (
     seq bigserial primary key, op text not null, slot_id uuid not null,
     connection_id uuid not null, user_id uuid not null, background boolean not null,
     state text not null, created_at timestamptz not null, expires_at timestamptz not null,
     max_concurrent int not null, max_per_person int not null,
     xid xid8 not null, snap pg_snapshot not null, tx_now timestamptz not null,
     clock timestamptz not null)`,
  // The signal version read by whoever wrote the slot (`SIGNAL_SEEN_SETTING`); empty if they did
  // not read it in that transaction.
  `alter table zz_watch_slot add column if not exists seen text`,
  `create table if not exists zz_watch_signal (
     seq bigserial primary key, family text not null, members uuid[] not null,
     last_granted boolean not null, version bigint not null,
     xid xid8 not null, snap pg_snapshot not null, tx_now timestamptz not null,
     clock timestamptz not null)`,
  `create or replace function zz_watch_job_note() returns trigger as $$
   begin
     insert into zz_watch_job (job_id, user_id, connection_id, refresh, status, run_after,
       lease_until, claimed_at, xid, snap, tx_now, clock)
     values (new.id, new.user_id, new.connection_id, new.refresh_key is not null, new.status,
       new.run_after, new.lease_until, new.claimed_at, pg_current_xact_id(),
       pg_current_snapshot(), now(), clock_timestamp());
     return null;
   end $$ language plpgsql`,
  `drop trigger if exists zz_watch_job_trigger on query_job`,
  `create trigger zz_watch_job_trigger after insert or update on query_job
     for each row execute function zz_watch_job_note()`,
  `create or replace function zz_watch_slot_note() returns trigger as $$
   declare r query_slot;
   begin
     if tg_op = 'DELETE' then r := old; else r := new; end if;
     insert into zz_watch_slot (op, slot_id, connection_id, user_id, background, state,
       created_at, expires_at, max_concurrent, max_per_person, seen, xid, snap, tx_now, clock)
     values (left(tg_op, 1), r.id, r.connection_id, r.user_id, r.background, r.state,
       r.created_at, r.expires_at, r.max_concurrent, r.max_per_person,
       nullif(current_setting('${SIGNAL_SEEN_SETTING}', true), ''), pg_current_xact_id(),
       pg_current_snapshot(), now(), clock_timestamp());
     return null;
   end $$ language plpgsql`,
  `drop trigger if exists zz_watch_slot_trigger on query_slot`,
  `create trigger zz_watch_slot_trigger after insert or update or delete on query_slot
     for each row execute function zz_watch_slot_note()`,
  `create or replace function zz_watch_signal_note() returns trigger as $$
   begin
     insert into zz_watch_signal (family, members, last_granted, version, xid, snap, tx_now, clock)
     values (new.family, new.members, new.last_granted, new.version, pg_current_xact_id(),
       pg_current_snapshot(), now(), clock_timestamp());
     return null;
   end $$ language plpgsql`,
  `drop trigger if exists zz_watch_signal_trigger on query_job_signal`,
  `create trigger zz_watch_signal_trigger after insert or update on query_job_signal
     for each row execute function zz_watch_signal_note()`,
];

/** Empties the watcher's history: each test judges only its own. */
export async function resetWatch(db: Database): Promise<void> {
  await db.execute(sql`truncate zz_watch_job, zz_watch_slot, zz_watch_signal`);
}

export async function installLoadTables(db: Database): Promise<void> {
  // Loose statements: an `execute` does not admit several at once.
  const statements = [
    `create table if not exists zz_load_control (key text primary key, value text not null)`,
    `create table if not exists zz_load_gate (name text primary key, open boolean not null default false)`,
    `create table if not exists zz_load_plan (
       id serial primary key, instance text not null, kind text not null, tag text not null,
       user_id uuid not null, workspace_id uuid not null, connection_id uuid not null,
       gate text, repeat int not null default 1, phase int not null default 1)`,
    `create table if not exists zz_load_event (
       id bigserial primary key, instance text not null, tag text not null, user_id uuid not null,
       connection_id uuid not null, outcome text not null, code text, reason text, cause text,
       message text, job_id uuid, at timestamptz not null default now())`,
    `create table if not exists zz_load_stat (instance text primary key, stats jsonb not null)`,
    // The watchers: how many run at once of each connection, of each person (foreground) and of each
    // person in each connection. They only count current slots: an expired one of a process that
    // died is not "running".
    `create table if not exists zz_peak_connection (connection_id uuid primary key, peak int not null)`,
    `create table if not exists zz_peak_person (user_id uuid primary key, peak int not null)`,
    `create table if not exists zz_peak_pair (
       connection_id uuid not null, user_id uuid not null, peak int not null,
       primary key (connection_id, user_id))`,
    // Those that note go in line by the row they note (`for update`, until their transaction
    // commits): without that, two slots taken at once do not see each other and the watcher would
    // note too little just when the distribution fails. It does not use advisory locks (ADR 0067).
    `create or replace function zz_peak_note() returns trigger as $$
     declare n int;
     begin
       if new.state <> 'running' then return null; end if;
       insert into zz_peak_connection values (new.connection_id, 0) on conflict do nothing;
       perform 1 from zz_peak_connection where connection_id = new.connection_id for update;
       select count(*) into n from query_slot
         where connection_id = new.connection_id and state = 'running' and expires_at > now();
       update zz_peak_connection set peak = greatest(peak, n) where connection_id = new.connection_id;
       if not new.background then
         insert into zz_peak_person values (new.user_id, 0) on conflict do nothing;
         perform 1 from zz_peak_person where user_id = new.user_id for update;
         select count(*) into n from query_slot
           where user_id = new.user_id and state = 'running' and not background and expires_at > now();
         update zz_peak_person set peak = greatest(peak, n) where user_id = new.user_id;
         insert into zz_peak_pair values (new.connection_id, new.user_id, 0) on conflict do nothing;
         perform 1 from zz_peak_pair where connection_id = new.connection_id and user_id = new.user_id for update;
         select count(*) into n from query_slot
           where user_id = new.user_id and connection_id = new.connection_id
             and state = 'running' and not background and expires_at > now();
         update zz_peak_pair set peak = greatest(peak, n)
           where connection_id = new.connection_id and user_id = new.user_id;
       end if;
       return null;
     end $$ language plpgsql`,
    `drop trigger if exists zz_peak_watch on query_slot`,
    `create trigger zz_peak_watch after insert or update on query_slot
       for each row execute function zz_peak_note()`,
    ...WATCH_STATEMENTS,
  ];
  for (const text of statements) await db.execute(sql.raw(text));
  for (const name of Object.keys(GATE_NUMBERS)) {
    await db.execute(sql`insert into zz_load_gate (name) values (${name}) on conflict do nothing`);
  }
}

// ── The gate, on the source side ───────────────────────────────────────────────────────

const GATE_POLL_MS = 20;

/**
 * Who waits for a gate and the database they look at. A single poll per process, not one per query.
 */
function gateWatcher(db: Database) {
  const waiting = new Map<GateName, Set<() => void>>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let looking = false;

  const look = async () => {
    if (looking) return;
    looking = true;
    try {
      const rows = await db.execute<{ name: GateName }>(
        sql`select name from zz_load_gate where open`,
      );
      for (const { name } of rows.rows) {
        for (const wake of [...(waiting.get(name) ?? [])]) wake();
      }
    } catch {
      // The test database may be closing: the next poll tries again.
    } finally {
      looking = false;
    }
  };

  return (name: GateName, signal: AbortSignal): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      const set = waiting.get(name) ?? new Set<() => void>();
      waiting.set(name, set);
      const stop = () => {
        set.delete(wake);
        signal.removeEventListener("abort", onAbort);
        if (timer !== undefined && [...waiting.values()].every((each) => each.size === 0)) {
          clearInterval(timer);
          timer = undefined;
        }
      };
      const wake = () => {
        stop();
        resolve();
      };
      const onAbort = () => {
        stop();
        reject(signal.reason);
      };
      if (signal.aborted) return onAbort();
      set.add(wake);
      signal.addEventListener("abort", onAbort, { once: true });
      if (timer === undefined) {
        timer = setInterval(() => void look(), GATE_POLL_MS);
        timer.unref();
      }
    });
}

function withGate(inner: AnyConnector, gate: ReturnType<typeof gateWatcher>): AnyConnector {
  return {
    ...inner,
    async open(config, context) {
      const session = await inner.open(config, context);
      const { execute } = session;
      if (!execute) return session;
      return {
        ...session,
        async execute(request, call) {
          const mark = /limit (\d+)\s*;?\s*$/i.exec(request.sql)?.[1];
          const name = mark === undefined ? undefined : GATE_OF.get(Number(mark));
          if (name !== undefined) await gate(name, call.signal);
          return execute.call(session, request, call);
        },
      };
    },
  };
}

/** An instance's dependencies: the database, the fake source with its gate and the box. */
export function buildDeps(options: WorldOptions): QueryJobDeps {
  const sample = createSampleSource({ port: LOAD_SAMPLE_PORT });
  const registry = createConnectorRegistry();
  registry.register(withGate(createMemoryInlineConnector([sample]), gateWatcher(options.db)));
  return {
    db: options.db,
    box: createSecretBox({
      keyring: secretKeyringFrom(options.boxKey),
      purpose: STORED_SECRETS_PURPOSE,
    }),
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    limits: {
      maxRows: 1000,
      timeoutMs: 10 * 60_000,
      maxResultBytes: 1024 * 1024,
      maxBytesRead: 10 ** 9,
    },
    concurrency: options.concurrency,
    fingerprintKey: fingerprintKey("secreto-de-la-instalacion-para-pruebas-123456"),
    files: createDiskFileStore(options.filesDir),
    jobTimeoutMs: 10 * 60_000,
    resultTtlMs: 60 * 60_000,
    resident: false,
    maxJobsPerPerson: options.maxJobsPerPerson,
  };
}

/**
 * El mundo de la prueba de carga (tarea 24 de F1, ADR 0114): lo que comparten la prueba y las
 * instancias que lanza. Son piezas de prueba y no se importan desde la app.
 *
 * Una "instancia" es un proceso de Node de verdad con su propio pool de conexiones a la misma base.
 * Lo que la prueba y las instancias se dicen va por tablas de la base (`zz_load_*`): nada depende de
 * cuánto tarda un proceso en contestar, solo de lo que ya quedó escrito.
 *
 * La compuerta: una consulta cuyo texto termina en `limit 7`, `8` o `9` queda retenida en la fuente
 * hasta que la prueba abre la compuerta de ese número. Es lo que hace que una consulta sea "pesada"
 * sin medir tiempo: pesa lo que la prueba decide, el tiempo que la prueba decide.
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
 * Cuántos trabajan la cola de consultas largas en cada instancia, con llamadas seguidas. La prueba lo
 * usa para ocuparlos a todos (`e2e/carga/instance.ts`).
 */
export const WORKERS_PER_INSTANCE = 2;

/** La consulta de una persona: la que se retiene lleva el número de su compuerta. */
export function loadQuery(gate: GateName | null): string {
  const base = "select * from `tienda`.`clientes`";
  return gate === null ? base : `${base} limit ${GATE_NUMBERS[gate]}`;
}

const GATE_OF = new Map<number, GateName>(
  (Object.entries(GATE_NUMBERS) as [GateName, number][]).map(([name, n]) => [n, name]),
);

/** Una llave de la caja de secretos para la prueba: la misma en la prueba y en sus instancias. */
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
 * El historial del vigilante de P4 (`vigilante.ts`): cada versión de cada consulta larga, de cada
 * lugar y de la señal, con la transacción que la escribió (`pg_current_xact_id`), lo que esa
 * transacción veía de las demás (`pg_current_snapshot`), su hora de inicio (`now()`) y la hora del
 * reloj al anotarla (`clock_timestamp()`). Los disparadores solo agregan filas: no leen otras tablas
 * ni toman candados, así que no cambian el orden de nada de lo que vigilan.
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
  // La versión de la señal que leyó quien escribió el lugar (`SIGNAL_SEEN_SETTING`); vacía si no la
  // leyó en esa transacción.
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

/** Vacía el historial del vigilante: cada prueba juzga solo lo suyo. */
export async function resetWatch(db: Database): Promise<void> {
  await db.execute(sql`truncate zz_watch_job, zz_watch_slot, zz_watch_signal`);
}

export async function installLoadTables(db: Database): Promise<void> {
  // Sentencias sueltas: un `execute` no admite varias a la vez.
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
    // Los vigilantes: cuántos corren a la vez de cada conexión, de cada persona (de primer plano) y
    // de cada persona en cada conexión. Solo cuentan lugares vigentes: uno vencido de un proceso que
    // murió no es "corriendo".
    `create table if not exists zz_peak_connection (connection_id uuid primary key, peak int not null)`,
    `create table if not exists zz_peak_person (user_id uuid primary key, peak int not null)`,
    `create table if not exists zz_peak_pair (
       connection_id uuid not null, user_id uuid not null, peak int not null,
       primary key (connection_id, user_id))`,
    // Los que anotan van en fila por la fila que anotan (`for update`, hasta que su transacción
    // confirma): sin eso, dos lugares tomados a la vez no se ven entre sí y el vigilante anotaría de
    // menos justo cuando el reparto falla. No usa candados de asesoría (ADR 0067).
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

// ── La compuerta, del lado de la fuente ─────────────────────────────────────────────────

const GATE_POLL_MS = 20;

/** Quien espera una compuerta y la base que mira. Un solo sondeo por proceso, no uno por consulta. */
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
      // La base de la prueba puede estar cerrándose: el siguiente sondeo lo vuelve a intentar.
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

/** Las dependencias de una instancia: la base, la fuente de mentira con su compuerta y la caja. */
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

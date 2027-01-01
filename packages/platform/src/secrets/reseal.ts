/**
 * The pass that seals the stored secrets again when the master key rotates. On setting a new key in
 * `MASTER_KEY` and the previous one in `MASTER_KEY_READ_ONLY`, what is stored still opens with the
 * previous one; this pass seals it again with the new one, one batch per call to the tasks entry
 * point, until nothing is left with the previous one and it can be retired.
 *
 * It takes only what the box knows how to open: a secret sealed with a key the installation no
 * longer has cannot be rotated, and stays where it is (`remaining` counts it, for the health screen
 * of a later phase). A secret that someone changed meanwhile is not overwritten.
 *
 * Each batch leaves a record in the audit (`secrets.resealed`, ADR 0113), one row per workspace
 * that had something sealed again. The row is written in the same transaction as the changes of the
 * batch: if the batch does not complete, neither the row nor the change remains, and if it does,
 * the row says what really happened. The row carries how many, from which keys and to which one (by
 * its identifier, never the key or anything derived from it), and whether nothing was left to
 * rotate in that workspace.
 *
 * Two instances do not do a batch at once: each batch takes the installation's turn (a row of
 * `app_setting`, with `for update skip locked`). Whoever does not get it neither waits nor hangs:
 * it says so (`busy`) and the next call does it. That way what each row says, "what is left", is
 * what there was when closing a batch that no one else was changing. The turn row also stores the
 * database time of the last batch that left rows, and a batch that started before that one does not
 * write: that way the most recent row of a workspace, by its time, is also the one with the newest
 * data.
 *
 * The batch is a transaction that holds the turn and the secrets it already changed. If the
 * instance running it stays stopped halfway without dying (a paused process, a network that drops
 * without warning), the database does not find out and no one else could rotate or save those
 * secrets. That is why the transaction carries its own idle session deadline
 * (`RESEAL_IDLE_TIMEOUT_MS`): past that while without the instance asking anything, the database
 * closes the session, undoes the whole batch and releases the turn and the rows. Nothing is lost:
 * the next call does it.
 */
import { type SecretBox, secretErrorReason } from "@mixto/core";
import {
  appSetting,
  connectionSecret,
  connectionSecretContext,
  type DatabaseExecutor,
  recordAudit,
  signInProvider,
  signInSecretContext,
} from "@mixto/db";
import { and, asc, count, eq, inArray, ne, sql } from "drizzle-orm";

/** How many secrets are sealed again on each call. */
export const RESEAL_BATCH = 200;

/** The `app_setting` row that gives the turn of the pass. It stores the time of the last batch. */
export const RESEAL_TURN_SETTING = "secrets.reseal_turn";

/**
 * How long the batch transaction may go without asking anything before the database closes it
 * (`idle_in_transaction_session_timeout`, only in this transaction). Between two statements of the
 * batch the instance only seals a secret again, which takes milliseconds. An instance that takes
 * longer than this between two statements loses the batch, which is undone whole and retried on the
 * next call; a half batch is never left.
 */
export const RESEAL_IDLE_TIMEOUT_MS = 30_000;

/**
 * Who ran the pass, as it is left in the audit: `tick` is the call to the tasks entry point (the
 * one `TICK_SECRET` authorizes); `direct` is whoever calls it without saying from where.
 */
export type ResealOrigin = "tick" | "direct";

export interface ResealResult {
  /** Those left with today's key. */
  resealed: number;
  /** Those that did not open with the key they say: altered or with another context. */
  failed: number;
  /**
   * Those still with another key after this pass, including those of keys that are no longer there.
   */
  remaining: number;
  /** Only if true: another instance had the turn and this pass did nothing. */
  busy?: true;
}

export interface ResealOptions {
  limit?: number;
  origin?: ResealOrigin;
  /** The idle session deadline of the batch transaction. Without it, `RESEAL_IDLE_TIMEOUT_MS`. */
  idleTimeoutMs?: number;
}

async function countRemaining(db: DatabaseExecutor, currentKeyId: string): Promise<number> {
  const [left] = await db
    .select({ n: count() })
    .from(connectionSecret)
    .where(ne(connectionSecret.keyId, currentKeyId));
  return left?.n ?? 0;
}

interface WorkspaceTally {
  resealed: number;
  failed: number;
  from: Set<string>;
}

export async function resealConnectionSecrets(
  db: DatabaseExecutor,
  box: SecretBox,
  options: ResealOptions = {},
): Promise<ResealResult> {
  const older = box.keyIds.filter((id) => id !== box.currentKeyId);
  if (older.length === 0) {
    return { resealed: 0, failed: 0, remaining: await countRemaining(db, box.currentKeyId) };
  }
  const limit = options.limit ?? RESEAL_BATCH;
  const origin = options.origin ?? "direct";
  const idleTimeoutMs = Math.max(1, Math.floor(options.idleTimeoutMs ?? RESEAL_IDLE_TIMEOUT_MS));
  // The turn row exists before asking for it, outside the batch transaction: two instances that
  // create it at once wait for each other no more than one statement.
  await db
    .insert(appSetting)
    .values({ key: RESEAL_TURN_SETTING, value: {} })
    .onConflictDoNothing({ target: appSetting.key });

  return db.transaction(async (tx): Promise<ResealResult> => {
    // Before anything else, the deadline: it holds from here to the end of the transaction and only
    // in it.
    await tx.execute(
      sql`select set_config('idle_in_transaction_session_timeout', ${`${idleTimeoutMs}ms`}, true)`,
    );
    // The turn, and that its last batch started before this one. The time of an audit row is that
    // of the start of its transaction (`now()`), and the list orders them by it (ADR 0077): a
    // transaction that started earlier but took the turn after another would leave an older row
    // with newer data, and "the most recent row" would say something false. That one is skipped.
    // The time condition goes whole inside parentheses: `and` does not put them, and without them
    // the `or` would hold for any `app_setting` row that had a time, not only the turn one.
    const turn = await tx
      .select({ key: appSetting.key })
      .from(appSetting)
      .where(
        and(
          eq(appSetting.key, RESEAL_TURN_SETTING),
          sql`((${appSetting.value} ->> 'lastBatchAt') is null or (${appSetting.value} ->> 'lastBatchAt')::timestamptz < now())`,
        ),
      )
      .for("update", { skipLocked: true });
    if (turn.length === 0) {
      return {
        resealed: 0,
        failed: 0,
        remaining: await countRemaining(tx, box.currentKeyId),
        busy: true,
      };
    }

    const rows = await tx
      .select({
        workspaceId: connectionSecret.workspaceId,
        connectionId: connectionSecret.connectionId,
        field: connectionSecret.field,
        value: connectionSecret.value,
        keyId: connectionSecret.keyId,
      })
      .from(connectionSecret)
      .where(inArray(connectionSecret.keyId, older))
      .orderBy(asc(connectionSecret.connectionId), asc(connectionSecret.field))
      .limit(limit);

    const tally = new Map<string, WorkspaceTally>();
    const tallyOf = (workspaceId: string): WorkspaceTally => {
      let entry = tally.get(workspaceId);
      if (!entry) {
        entry = { resealed: 0, failed: 0, from: new Set() };
        tally.set(workspaceId, entry);
      }
      return entry;
    };
    let resealed = 0;
    let failed = 0;
    for (const row of rows) {
      const context = connectionSecretContext(row.workspaceId, row.connectionId, row.field);
      let value: string;
      try {
        value = await box.reseal(row.value, context);
      } catch (error) {
        if (secretErrorReason(error) === null) throw error;
        failed += 1;
        tallyOf(row.workspaceId).failed += 1;
        continue;
      }
      const updated = await tx
        .update(connectionSecret)
        .set({ value, keyId: box.currentKeyId })
        .where(
          and(
            eq(connectionSecret.connectionId, row.connectionId),
            eq(connectionSecret.field, row.field),
            // Only if no one changed it meanwhile.
            eq(connectionSecret.value, row.value),
          ),
        )
        .returning({ field: connectionSecret.field });
      if (updated.length > 0) {
        resealed += updated.length;
        const entry = tallyOf(row.workspaceId);
        entry.resealed += updated.length;
        entry.from.add(row.keyId);
      }
    }

    // What is left per workspace, counted inside the same transaction and with the turn taken: it
    // is what that workspace's audit row asserts.
    const leftByWorkspace = await tx
      .select({ workspaceId: connectionSecret.workspaceId, n: count() })
      .from(connectionSecret)
      .where(ne(connectionSecret.keyId, box.currentKeyId))
      .groupBy(connectionSecret.workspaceId);
    const left = new Map(leftByWorkspace.map((entry) => [entry.workspaceId, entry.n]));
    const remaining = leftByWorkspace.reduce((sum, entry) => sum + entry.n, 0);

    for (const [workspaceId, entry] of tally) {
      if (entry.resealed === 0) continue;
      const workspaceRemaining = left.get(workspaceId) ?? 0;
      await recordAudit(tx, {
        workspaceId,
        actorId: null,
        action: "secrets.resealed",
        entityType: "connection_secret",
        after: {
          origin,
          resealed: entry.resealed,
          failed: entry.failed,
          remaining: workspaceRemaining,
          complete: workspaceRemaining === 0,
          fromKeyIds: [...entry.from].sort(),
          toKeyId: box.currentKeyId,
        },
      });
    }
    if ([...tally.values()].some((entry) => entry.resealed > 0)) {
      await tx
        .update(appSetting)
        .set({ value: sql`jsonb_build_object('lastBatchAt', now())` })
        .where(eq(appSetting.key, RESEAL_TURN_SETTING));
    }
    return { resealed, failed, remaining };
  });
}

/**
 * The same for the secrets of the identity providers set up in the app (ADR 0383). There are three at
 * most and they belong to no workspace, so there is no batch, no turn and no audit row: two
 * instances at once seal the same thing, and the one that arrives second finds it changed and leaves
 * it.
 */
export async function resealSignInProviders(
  db: DatabaseExecutor,
  box: SecretBox,
): Promise<{ resealed: number; failed: number }> {
  const rows = await db
    .select({ kind: signInProvider.kind, sealed: signInProvider.secretSealed })
    .from(signInProvider);
  let resealed = 0;
  let failed = 0;
  for (const { kind, sealed } of rows) {
    if (sealed === null) continue;
    try {
      if (box.isCurrent(sealed)) continue;
      const secretSealed = await box.reseal(sealed, signInSecretContext(kind));
      const updated = await db
        .update(signInProvider)
        .set({ secretSealed })
        .where(and(eq(signInProvider.kind, kind), eq(signInProvider.secretSealed, sealed)))
        .returning({ kind: signInProvider.kind });
      resealed += updated.length;
    } catch (error) {
      if (secretErrorReason(error) === null) throw error;
      failed += 1;
    }
  }
  return { resealed, failed };
}

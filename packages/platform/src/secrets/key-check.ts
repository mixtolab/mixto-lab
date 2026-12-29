/**
 * Check of the master key. The installation stores a known text, sealed with its key, in
 * `app_setting`. If later the app runs with another key (a restore with the wrong key, a badly
 * copied variable), that text does not open and it is noticed at once, before the app seals new
 * secrets with a key that does not match what is stored.
 *
 * - The first call to the tasks entry point creates it (`ensureKeyCheck`).
 * - If it was sealed by a key that can now only open (it is being rotated), it is sealed again with
 *   today's, so that retiring the old key does not leave it unopenable.
 * - `/api/health` reads it (`readKeyCheck`) and the restore guide uses it to know whether the key
 *   that was set is that of the backup.
 *
 * The stored value is the sealed text as is: its format already carries a version (`mxs1`).
 */
import { type SecretBox, secretErrorReason } from "@mixto/core";
import { appSetting, type DatabaseExecutor } from "@mixto/db";
import { eq, sql } from "drizzle-orm";

export const KEY_CHECK_SETTING = "secrets.key_check";
/** What the sealed thing is. If it were copied to another place, it would not open. */
export const KEY_CHECK_CONTEXT = "installation/app_setting/secrets.key_check";
const KEY_CHECK_TEXT = "mixto/key-check/v1";

/**
 * - `ok`: the installation key opens what is stored.
 * - `mismatch`: what is stored does not open with any of the installation's keys.
 * - `missing`: there is no check yet (new installation, before the first call).
 */
export type KeyCheckStatus = "ok" | "mismatch" | "missing";

async function readSealed(db: DatabaseExecutor): Promise<unknown> {
  const rows = await db
    .select({ value: appSetting.value })
    .from(appSetting)
    .where(eq(appSetting.key, KEY_CHECK_SETTING));
  return rows[0]?.value;
}

/**
 * Opens what is sealed and says whether it is the expected text. A failure of the box counts as
 * `mismatch`.
 */
async function opens(box: SecretBox, sealed: unknown): Promise<boolean> {
  if (typeof sealed !== "string") return false;
  try {
    return (await box.open(sealed, KEY_CHECK_CONTEXT)) === KEY_CHECK_TEXT;
  } catch (error) {
    // Only a failure of the box says the key does not match; anything else is a real error.
    if (secretErrorReason(error) !== null) return false;
    throw error;
  }
}

/** Reads the check without writing anything. */
export async function readKeyCheck(db: DatabaseExecutor, box: SecretBox): Promise<KeyCheckStatus> {
  const sealed = await readSealed(db);
  if (sealed === undefined) return "missing";
  return (await opens(box, sealed)) ? "ok" : "mismatch";
}

/**
 * Leaves the check ready: creates it if missing and seals it again with today's key if it was
 * sealed by a key that can now only open. It never overwrites one that does not open: that is
 * exactly what it warns about.
 */
export async function ensureKeyCheck(
  db: DatabaseExecutor,
  box: SecretBox,
): Promise<Exclude<KeyCheckStatus, "missing">> {
  let sealed = await readSealed(db);
  if (sealed === undefined) {
    const fresh = await box.seal(KEY_CHECK_TEXT, KEY_CHECK_CONTEXT);
    // Two instances at once: the first wins and the other reads its own.
    await db
      .insert(appSetting)
      .values({ key: KEY_CHECK_SETTING, value: fresh })
      .onConflictDoNothing({ target: appSetting.key });
    sealed = await readSealed(db);
  }
  if (!(await opens(box, sealed))) return "mismatch";
  if (typeof sealed === "string" && !box.isCurrent(sealed)) {
    const resealed = await box.reseal(sealed, KEY_CHECK_CONTEXT);
    // Only if no one changed it meanwhile.
    await db
      .update(appSetting)
      .set({ value: resealed })
      .where(
        sql`${appSetting.key} = ${KEY_CHECK_SETTING} and ${appSetting.value} = ${JSON.stringify(sealed)}::jsonb`,
      );
  }
  return "ok";
}

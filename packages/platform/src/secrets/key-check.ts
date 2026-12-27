/**
 * Comprobación de la llave maestra. La instalación guarda un texto conocido, sellado con su
 * llave, en `app_setting`. Si más adelante la app corre con otra llave (una restauración con
 * la llave equivocada, una variable mal copiada), ese texto no abre y se nota de inmediato,
 * antes de que la app selle secretos nuevos con una llave que no corresponde a lo guardado.
 *
 * - Lo crea la primera llamada al punto de entrada de tareas (`ensureKeyCheck`).
 * - Si lo selló una llave que ahora solo abre (se está rotando), se vuelve a sellar con la de
 *   hoy, para que retirar la llave vieja no lo deje sin abrir.
 * - `/api/health` lo lee (`readKeyCheck`) y la guía de restauración lo usa para saber si la
 *   llave que se puso es la del respaldo.
 *
 * El valor guardado es el texto sellado tal cual: su formato ya lleva versión (`mxs1`).
 */
import { type SecretBox, secretErrorReason } from "@mixto/core";
import { appSetting, type DatabaseExecutor } from "@mixto/db";
import { eq, sql } from "drizzle-orm";

export const KEY_CHECK_SETTING = "secrets.key_check";
/** Qué es lo sellado. Si se copiara a otro lugar, no abriría. */
export const KEY_CHECK_CONTEXT = "installation/app_setting/secrets.key_check";
const KEY_CHECK_TEXT = "mixto/key-check/v1";

/**
 * - `ok`: la llave de la instalación abre lo guardado.
 * - `mismatch`: lo guardado no abre con ninguna llave de la instalación.
 * - `missing`: todavía no hay comprobación (instalación nueva, antes de la primera llamada).
 */
export type KeyCheckStatus = "ok" | "mismatch" | "missing";

async function readSealed(db: DatabaseExecutor): Promise<unknown> {
  const rows = await db
    .select({ value: appSetting.value })
    .from(appSetting)
    .where(eq(appSetting.key, KEY_CHECK_SETTING));
  return rows[0]?.value;
}

/** Abre lo sellado y dice si es el texto esperado. Una falla de la caja cuenta como `mismatch`. */
async function opens(box: SecretBox, sealed: unknown): Promise<boolean> {
  if (typeof sealed !== "string") return false;
  try {
    return (await box.open(sealed, KEY_CHECK_CONTEXT)) === KEY_CHECK_TEXT;
  } catch (error) {
    // Solo una falla de la caja dice que la llave no corresponde; otra cosa es un error real.
    if (secretErrorReason(error) !== null) return false;
    throw error;
  }
}

/** Lee la comprobación sin escribir nada. */
export async function readKeyCheck(db: DatabaseExecutor, box: SecretBox): Promise<KeyCheckStatus> {
  const sealed = await readSealed(db);
  if (sealed === undefined) return "missing";
  return (await opens(box, sealed)) ? "ok" : "mismatch";
}

/**
 * Deja lista la comprobación: la crea si falta y la vuelve a sellar con la llave de hoy si la
 * selló una llave que ahora solo abre. Nunca pisa una que no abre: eso es justo lo que avisa.
 */
export async function ensureKeyCheck(
  db: DatabaseExecutor,
  box: SecretBox,
): Promise<Exclude<KeyCheckStatus, "missing">> {
  let sealed = await readSealed(db);
  if (sealed === undefined) {
    const fresh = await box.seal(KEY_CHECK_TEXT, KEY_CHECK_CONTEXT);
    // Dos instancias a la vez: gana la primera y la otra lee la suya.
    await db
      .insert(appSetting)
      .values({ key: KEY_CHECK_SETTING, value: fresh })
      .onConflictDoNothing({ target: appSetting.key });
    sealed = await readSealed(db);
  }
  if (!(await opens(box, sealed))) return "mismatch";
  if (typeof sealed === "string" && !box.isCurrent(sealed)) {
    const resealed = await box.reseal(sealed, KEY_CHECK_CONTEXT);
    // Solo si nadie la cambió entretanto.
    await db
      .update(appSetting)
      .set({ value: resealed })
      .where(
        sql`${appSetting.key} = ${KEY_CHECK_SETTING} and ${appSetting.value} = ${JSON.stringify(sealed)}::jsonb`,
      );
  }
  return "ok";
}

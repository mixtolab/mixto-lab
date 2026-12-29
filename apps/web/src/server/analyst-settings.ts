/**
 * The model the analyst of a workspace uses (ADR 0300): provider, model, key and the daily limit
 * per person. Changing it takes `agent.configure` and leaves its audit row in the same
 * transaction. The key is sealed before it is stored and is never returned, logged or audited;
 * only `openAnalystChoice` opens it, to call the provider.
 */

import { ENGINE_PROVIDERS, type EngineChoice, type EngineProvider } from "@mixto/agent";
import { isKnownModel } from "@mixto/agent/pi";
import {
  type Actor,
  ANALYST_API_KEY_MAX_LENGTH,
  ANALYST_QUESTIONS_PER_DAY_MAX,
  AppError,
  assertCan,
  type SecretBox,
} from "@mixto/core";
import { analystSettings, type Database, type DatabaseExecutor, recordAudit } from "@mixto/db";
import { eq } from "drizzle-orm";

/** What the screen may know. The key is not part of it: only that there is one. */
export interface AnalystSettingsView {
  readonly provider: EngineProvider;
  readonly model: string;
  readonly questionsPerDay: number | null;
}

export interface AnalystSettingsInput {
  readonly provider: unknown;
  readonly model: unknown;
  /** Empty keeps the stored key, which only works for the same provider. */
  readonly apiKey: unknown;
  readonly questionsPerDay: unknown;
}

const keyContext = (workspaceId: string) => `workspace/${workspaceId}/analyst/api-key`;

const invalid = (field: string, message: string) =>
  new AppError("validation_failed", message, { details: { field } });

async function read(db: DatabaseExecutor, workspaceId: string) {
  const [row] = await db
    .select()
    .from(analystSettings)
    .where(eq(analystSettings.workspaceId, workspaceId));
  return row;
}

/** A provider the installation no longer offers leaves the analyst off, not broken. */
function viewOf(row: Awaited<ReturnType<typeof read>>): AnalystSettingsView | null {
  if (row === undefined) return null;
  const provider = ENGINE_PROVIDERS.find((one) => one === row.provider);
  if (provider === undefined || !isKnownModel(provider, row.model)) return null;
  return { provider, model: row.model, questionsPerDay: row.questionsPerDay };
}

export async function getAnalystSettings(
  db: DatabaseExecutor,
  workspaceId: string,
): Promise<AnalystSettingsView | null> {
  return viewOf(await read(db, workspaceId));
}

/** The provider, model and key to call. Null: the analyst is off. */
export async function openAnalystChoice(
  db: DatabaseExecutor,
  box: SecretBox,
  workspaceId: string,
): Promise<(EngineChoice & { questionsPerDay: number | null }) | null> {
  const row = await read(db, workspaceId);
  const view = viewOf(row);
  if (row === undefined || view === null) return null;
  return { ...view, apiKey: await box.open(row.apiKeySealed, keyContext(workspaceId)) };
}

export async function saveAnalystSettings(
  deps: { readonly db: Database; readonly box: SecretBox },
  actor: Actor,
  workspaceId: string,
  input: AnalystSettingsInput,
): Promise<void> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId });
  const provider = ENGINE_PROVIDERS.find((one) => one === input.provider);
  if (provider === undefined) throw invalid("provider", "Unknown provider");
  const { model, apiKey, questionsPerDay } = input;
  if (typeof model !== "string" || !isKnownModel(provider, model)) {
    throw invalid("model", "Unknown model for that provider");
  }
  if (typeof apiKey !== "string" || apiKey.trim().length > ANALYST_API_KEY_MAX_LENGTH) {
    throw invalid("apiKey", "The key is not valid");
  }
  if (
    questionsPerDay !== null &&
    (typeof questionsPerDay !== "number" ||
      !Number.isInteger(questionsPerDay) ||
      questionsPerDay < 1 ||
      questionsPerDay > ANALYST_QUESTIONS_PER_DAY_MAX)
  ) {
    throw invalid("questionsPerDay", "The daily limit is out of range");
  }
  const key = apiKey.trim();
  await deps.db.transaction(async (tx) => {
    const before = await read(tx, workspaceId);
    // A key belongs to its provider: the stored one is never sent to another.
    if (key === "" && before?.provider !== provider) throw invalid("apiKey", "Write the key");
    const apiKeySealed =
      key === "" && before !== undefined
        ? before.apiKeySealed
        : await deps.box.seal(key, keyContext(workspaceId));
    const next = { provider, model, apiKeySealed, questionsPerDay, updatedBy: actor.userId };
    await tx
      .insert(analystSettings)
      .values({ workspaceId, ...next })
      .onConflictDoUpdate({ target: analystSettings.workspaceId, set: next });
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.userId,
      action: "analyst_settings.changed",
      entityType: "analyst_settings",
      entityId: workspaceId,
      before:
        before === undefined
          ? undefined
          : {
              provider: before.provider,
              model: before.model,
              questionsPerDay: before.questionsPerDay,
            },
      after: { provider, model, questionsPerDay, keyReplaced: key !== "" },
    });
  });
}

/** Turns the analyst off: the stored key is deleted. */
export async function removeAnalystSettings(
  deps: { readonly db: Database },
  actor: Actor,
  workspaceId: string,
): Promise<void> {
  assertCan(actor, "agent.configure", { type: "workspace", workspaceId });
  await deps.db.transaction(async (tx) => {
    const before = await read(tx, workspaceId);
    if (before === undefined) return;
    await tx.delete(analystSettings).where(eq(analystSettings.workspaceId, workspaceId));
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.userId,
      action: "analyst_settings.changed",
      entityType: "analyst_settings",
      entityId: workspaceId,
      before: { provider: before.provider, model: before.model },
    });
  });
}

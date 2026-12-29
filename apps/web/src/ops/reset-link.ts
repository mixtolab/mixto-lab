/**
 * Console command for whoever operates the installation: it generates the link with which a person chooses
 * another password, when nobody can generate it from the screen (the only owner of an installation without
 * mail, or whoever lost their mailbox in an installation with mail).
 *
 * node ops/reset-link.mjs <email>
 *
 * It reads only `DATABASE_URL`, `APP_URL` and `PLAINTEXT_NETWORKS`. It writes the link alone, on one line, to
 * standard output: it is the only thing that carries the token. The rest goes to error output as a JSON log,
 * without the token. The command does not ask for, show or save passwords: the person chooses theirs on
 * opening the link, which serves only once and expires in 30 minutes, counted with the database clock.
 *
 * It ends with 0 if it generated the link, 1 if it could not (configuration, account or database) and 2 if it
 * was called wrongly.
 */
import { type ConfigProblem, configSchema, createLogger } from "@mixto/core";
import { closeDatabase, createDatabase, type Database, readDatabaseCommandConfig } from "@mixto/db";
import { createResetLinkAsOperator, resetLink } from "../server/auth/password-reset";

export interface CommandIo {
  /** Standard output: only the link. */
  out: (line: string) => void;
  /** Error output: the log in JSON. */
  err: (line: string) => void;
}

export const USAGE = "reset-link <email>";

const commandConfig = configSchema.pick({ APP_URL: true });

/**
 * The variables the command uses, with the same rules as on starting the app: also the encrypted
 * database if it is on another machine and the verified certificates (`readDatabaseCommandConfig`).
 */
function readConfig(
  env: Record<string, string | undefined>,
): { ok: true; databaseUrl: string; appUrl: string } | { ok: false; problems: ConfigProblem[] } {
  const database = readDatabaseCommandConfig(env);
  const appUrl = env.APP_URL?.trim() || undefined;
  const app = commandConfig.safeParse({ APP_URL: appUrl });
  if (database.ok && app.success) {
    return { ok: true, databaseUrl: database.databaseUrl, appUrl: app.data.APP_URL };
  }
  const problems = database.ok ? [] : [...database.problems];
  if (!app.success) {
    for (const issue of app.error.issues) {
      // The validation message never repeats the value.
      problems.push({
        variable: "APP_URL",
        problem: appUrl === undefined ? "is missing" : issue.message,
      });
    }
  }
  return { ok: false, problems };
}

export async function runResetLinkCommand(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  io: CommandIo,
  /** Only for tests. Without it, expiry is counted with the database clock. */
  now?: () => Date,
): Promise<number> {
  const log = createLogger({ sink: io.err, bindings: { command: "reset-link" } });
  const args = argv.filter((arg) => arg !== "--");
  const [email] = args;
  if (args.length !== 1 || email === undefined || email.startsWith("-") || !email.includes("@")) {
    log.error("ops.reset_link.usage", { usage: USAGE });
    return 2;
  }
  const config = readConfig(env);
  if (!config.ok) {
    log.error("ops.reset_link.config_invalid", { problems: config.problems });
    return 1;
  }

  let db: Database | undefined;
  try {
    db = createDatabase(config.databaseUrl, {
      poolMax: 1,
      onPoolError: (error) => log.error("db.pool_error", { error }),
    });
    const created = await createResetLinkAsOperator(db, { email }, now?.());
    if (!created) {
      log.error("ops.reset_link.no_account", { email });
      return 1;
    }
    io.out(resetLink(config.appUrl, created.token));
    // What stays in the operator's log: whose link it is and until when it is valid.
    log.info("ops.reset_link.created", {
      userId: created.userId,
      email: created.email,
      expiresAt: created.expiresAt,
      auditedWorkspaces: created.workspaces,
    });
    if (created.signsInWithProvider) {
      // The link is not denied: whoever operates may need it if the provider does not answer.
      log.warn("ops.reset_link.signs_in_with_provider", {
        userId: created.userId,
        hint: "This person signs in with the identity provider and would not notice a new password. Check who asked for the link before handing it over.",
      });
    }
    return 0;
  } catch (error) {
    log.error("ops.reset_link.failed", { error });
    return 1;
  } finally {
    if (db) await closeDatabase(db).catch(() => undefined);
  }
}

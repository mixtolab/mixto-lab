/**
 * The privacy policy says what the product does. If one of these fails, the product changed: correct
 * the policy in both languages, with its date, and publish it before the version that brings the change.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DOWNLOAD } from "../src/pages";
import { ROOT } from "../src/root";
import { en } from "../src/words/en";
import { es } from "../src/words/es";

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

it("signing in with Google asks for the basic data of the account and nothing else", () => {
  const scopes = read("apps/web/src/server/auth/sign-in-providers.ts");
  expect(scopes).toContain('google: "openid email profile"');
});

it("the Mac app looks for versions only on GitHub", () => {
  const { plugins } = JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json"));
  const hosts = plugins.updater.endpoints.map((address: string) => new URL(address).host);
  expect(hosts).toEqual(["github.com"]);
});

it("the download is the one the repository offers", () => {
  expect(read("README.md")).toContain(DOWNLOAD);
});

it("how long the usage is kept is what the policy says", () => {
  const kept = read("packages/platform/src/jobs/builtin.ts");
  expect(kept).toMatch(/\bpageOpensMs: 90 \* DAY,/);
  expect(kept).toMatch(/\bqueryRunsMs: 90 \* DAY,/);
  expect(read("packages/core/src/agent-activity.ts")).toMatch(/_RETENTION_DAYS_DEFAULT = 90;/);
  for (const { privacy } of [en, es]) {
    const said = JSON.stringify(privacy.sections[1]).match(/\d+ (days|días)/g);
    expect(said?.map(Number.parseFloat)).toEqual([90, 90, 90]);
  }
});

/** Each table that keeps something of a person, and the words of the policy that say so. */
const SAID: Record<string, [inEnglish: string, inSpanish: string]> = {
  account: ["the accounts of the people who use it", "las cuentas de quienes la usan"],
  password_reset: ["the password", "la contraseña"],
  session: ["each session was opened from", "se abrió cada sesión"],
  member: ["The last time you came in.", "La última vez que entraste."],
  group_member: ["groups and permissions", "grupos y permisos"],
  user_attribute_value: ["groups and permissions", "grupos y permisos"],
  page_open: ["The pages you open.", "Las páginas que abres."],
  query_run: ["The queries.", "Las consultas."],
  // The queue of queries, which empties by itself.
  query_job: ["The queries.", "Las consultas."],
  query_slot: ["The queries.", "Las consultas."],
  query_person_lock: ["The queries.", "Las consultas."],
  agent_grant: ["The analyst and your agents.", "El analista y tus agentes."],
  agent_call: ["what each agent read", "qué leyó cada agente"],
  analyst_turn: ["what each question to the analyst cost", "cuánto costó cada pregunta"],
  audit_log: ["The changes.", "Los cambios."],
  dataset_draft: ["your drafts", "tus borradores"],
  data_model_draft: ["your drafts", "tus borradores"],
  user_page_favorite: ["your favorite pages", "tus páginas favoritas"],
  user_page_state: ["what you last chose in each page", "lo último que elegiste en cada página"],
};

it("what is kept of each person is in the policy", () => {
  const ofAPerson = read("packages/db/src/schema.ts")
    .split("= pgTable(")
    .slice(1)
    .filter((table) => /\b(userId|actorId): uuid\(/.test(table))
    .map((table) => table.match(/"(\w+)"/)?.[1]);
  // A table that is not here keeps something of a person: say it in the policy, and then add it.
  expect(ofAPerson.sort()).toEqual(Object.keys(SAID).sort());
  for (const [place, { privacy }] of [en, es].entries()) {
    const policy = JSON.stringify(privacy.sections);
    for (const words of Object.values(SAID)) expect(policy).toContain(words[place]);
  }
});

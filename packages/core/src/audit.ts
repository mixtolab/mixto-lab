/**
 * Actions that leave a row in the audit log. It is a closed list: each task that adds a new change
 * adds its action here, and its text in both languages. The names do not change once published,
 * because the old rows keep them.
 */
export const AUDIT_ACTIONS = [
  "workspace.created",
  "workspace.updated",
  "member.role_changed",
  "member.removed",
  "invitation.created",
  "invitation.revoked",
  "invitation.accepted",
  "password_reset.requested",
  "password_reset.link_created",
  "password_reset.operator_link_created",
  "password_reset.completed",
  "connection.created",
  "connection.updated",
  "connection.deleted",
  "dataset.created",
  "dataset.updated",
  "dataset.deleted",
  "dataset.version_saved",
  "dataset.published",
  "data_access.attribute_created",
  "data_access.attribute_deleted",
  "data_access.grant_set",
  "data_access.policy_set",
  "materialization.refreshed",
  "materialization.deleted",
  "dataset.schema_changed",
  "file_upload.created",
  "file_upload.deleted",
  // F1 task 19 (ADR 0043): the list of F1 actions is closed here.
  "cache.invalidated",
  "connection.tested",
  "connection.catalog_refreshed",
  "dataset.prewarm_changed",
  "query_run.pruned",
  "file_upload.expired",
  // Account screen (ADR 0060).
  "account.password_changed",
  "account.sessions_closed",
  "member.sessions_closed",
  // Each person changes their own name (ADR 0382).
  "account.name_changed",
  // Read warning threshold (ADR 0090): it ran over the threshold with nobody to confirm.
  "query_run.read_unconfirmed",
  // Re-encryption of the stored secrets when the master key is rotated (ADR 0113).
  "secrets.resealed",
  // F2, task 5 (ADR 0159).
  "page.created",
  "page.version_saved",
  "page.published",
  // Changing a page's details (ADR 0252).
  "page.renamed",
  // Deleting a page and bringing it back (ADR 0252).
  "page.deleted",
  "page.restored",
  // F2, task 7 (ADR 0162).
  "comparison_rule.created",
  "comparison_rule.updated",
  "comparison_rule.deleted",
  "data_model.created",
  "data_model.updated",
  "data_model.deleted",
  "data_model.version_saved",
  "data_model.published",
  "data_model.open_tables_changed",
  "data_model.measure_verified",
  "data_model.measure_unverified",
  // What whoever uses the data asks for (ADR 0393).
  "data_request.created",
  "data_request.answered",
  "data_request.withdrawn",
  // Agent grants (F2b, task 2, ADR 0259).
  "agent_grant.created",
  "agent_grant.revoked",
  "agent_grant.all_revoked",
  // Saved datasets (F4, task 3, ADR 0269).
  "dataset.saved_changed",
  "dataset.saved_refreshed",
  // A theme with changes moves to today's factory theme (ADR 0276).
  "theme.factory_accepted",
  // The agents' switch and limits (F2b, task 12, ADR 0281).
  "agent_settings.changed",
  // The model of the analyst on the screen (ADR 0300).
  "analyst_settings.changed",
  // What people sign in with (ADR 0383): what the owner sets up, and what each one connects.
  "sign_in_provider.changed",
  "sign_in_provider.removed",
  "account.provider_connected",
  "account.provider_removed",
  "account.password_created",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === "string" && (AUDIT_ACTIONS as readonly string[]).includes(value);
}

/**
 * Acciones que dejan una fila en el registro de auditoría. Es una lista cerrada: cada tarea que
 * agrega un cambio nuevo suma aquí su acción y su texto en los dos idiomas. Los nombres no
 * cambian una vez publicados, porque las filas viejas los conservan.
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
  // Tarea 19 de F1 (ADR 0043): la lista de acciones de F1 se cierra aquí.
  "cache.invalidated",
  "connection.tested",
  "connection.catalog_refreshed",
  "dataset.prewarm_changed",
  "query_run.pruned",
  "file_upload.expired",
  // Pantalla de cuenta (ADR 0060).
  "account.password_changed",
  "account.sessions_closed",
  "member.sessions_closed",
  // Umbral de aviso de lectura (ADR 0090): corrió sobre el umbral sin nadie que confirmara.
  "query_run.read_unconfirmed",
  // Recifrado de los secretos guardados al rotar la llave maestra (ADR 0113).
  "secrets.resealed",
  // F2, tarea 5 (ADR 0159).
  "page.created",
  "page.version_saved",
  "page.published",
  // Cambiar la ficha de una página (ADR 0252).
  "page.renamed",
  // Borrar una página y traerla de vuelta (ADR 0252).
  "page.deleted",
  "page.restored",
  // F2, tarea 7 (ADR 0162).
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
  // Autorizaciones de agentes (F2b, tarea 2, ADR 0259).
  "agent_grant.created",
  "agent_grant.revoked",
  "agent_grant.all_revoked",
  // Datasets guardados (F4, tarea 3, ADR 0269).
  "dataset.saved_changed",
  "dataset.saved_refreshed",
  // Un tema con cambios pasa al tema de fábrica de hoy (ADR 0276).
  "theme.factory_accepted",
  // El interruptor y los límites de los agentes (F2b, tarea 12, ADR 0281).
  "agent_settings.changed",
  // The model of the analyst on the screen (ADR 0300).
  "analyst_settings.changed",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === "string" && (AUDIT_ACTIONS as readonly string[]).includes(value);
}

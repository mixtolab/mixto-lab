/**
 * El refresco de lo vencido no tenía nada que hacer (ADR 0111): otro ya calcula esa llave (`busy`),
 * ya hay algo vigente (`fresh`), la caché no respondió (`unavailable`), la política de hoy no
 * guarda nada (`no_cache`) o los límites de la instalación cambiaron desde que se pidió y lo que
 * saldría ya no sería lo de esa llave (`limits_changed`). No es una falla ni una ejecución: no deja
 * fila en el historial, y la consulta larga que lo pidió termina sin resultado.
 */
export type RefreshSkipReason = "busy" | "fresh" | "unavailable" | "no_cache" | "limits_changed";

export class QueryRefreshSkipped extends Error {
  constructor(readonly reason: RefreshSkipReason) {
    super(`Nothing to refresh: ${reason}`);
    this.name = "QueryRefreshSkipped";
  }
}

/**
 * El registro de conectores instalados. La app arma uno al arrancar y anota ahí cada conector;
 * desde entonces nadie pregunta por una fuente en particular: se pide un conector por su `id` y
 * se lee su manifiesto.
 *
 * Anotar un conector lo revisa entero: manifiesto válido, escrito para esta versión del
 * contrato, con lo que promete, y con un `id` que nadie más usa.
 */
import { AppError } from "@mixto/core";
import { type AnyConnector, checkConnector } from "./connector";
import type { ConnectorManifest } from "./manifest";

export interface ConnectorRegistry {
  /** Anota un conector. Lanza un error si no cumple el contrato o si su `id` ya está tomado. */
  register(connector: AnyConnector): void;
  /** El conector con ese `id`, o `undefined`. */
  get(id: string): AnyConnector | undefined;
  /** El conector con ese `id`. Lanza `not_found` si no está instalado. */
  require(id: string): AnyConnector;
  /** Los manifiestos de los conectores instalados, ordenados por `id`. */
  list(): readonly ConnectorManifest[];
}

export function createConnectorRegistry(): ConnectorRegistry {
  const connectors = new Map<string, AnyConnector>();

  return Object.freeze({
    register(connector: AnyConnector) {
      // Se revisa de nuevo aquí: lo que llega pudo no pasar por `defineConnector`.
      const checked = checkConnector(connector);
      const { id } = checked.manifest;
      if (connectors.has(id)) {
        throw new AppError("conflict", `A connector with id "${id}" is already registered`, {
          details: { reason: "duplicate_connector", connector: id },
        });
      }
      connectors.set(id, checked);
    },

    get(id: string) {
      return connectors.get(id);
    },

    require(id: string) {
      const connector = connectors.get(id);
      if (!connector) {
        throw new AppError("not_found", "That connector is not installed", {
          details: { reason: "unknown_connector" },
        });
      }
      return connector;
    },

    list() {
      return [...connectors.values()]
        .map((connector) => connector.manifest)
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    },
  });
}

/**
 * The registry of installed connectors. The app builds one on startup and notes each connector
 * there; from then on no one asks about a source in particular: a connector is requested by its
 * `id` and its manifest is read.
 *
 * Noting a connector checks it whole: valid manifest, written for this version of the contract,
 * with what it promises, and with an `id` no one else uses.
 */
import { AppError } from "@mixto/core";
import { type AnyConnector, checkConnector } from "./connector";
import type { ConnectorManifest } from "./manifest";

export interface ConnectorRegistry {
  /**
   * Notes a connector. Throws an error if it does not meet the contract or if its `id` is already
   * taken.
   */
  register(connector: AnyConnector): void;
  /** The connector with that `id`, or `undefined`. */
  get(id: string): AnyConnector | undefined;
  /** The connector with that `id`. Throws `not_found` if it is not installed. */
  require(id: string): AnyConnector;
  /** The manifests of the installed connectors, ordered by `id`. */
  list(): readonly ConnectorManifest[];
}

export function createConnectorRegistry(): ConnectorRegistry {
  const connectors = new Map<string, AnyConnector>();

  return Object.freeze({
    register(connector: AnyConnector) {
      // It is checked again here: what arrives may not have gone through `defineConnector`.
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

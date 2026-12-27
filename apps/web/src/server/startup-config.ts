/**
 * Todo lo que la configuración tiene que cumplir para que la app arranque, sin conectar a nada. Lo
 * corre el arranque (`instrumentation-node.ts`) y lo corre `ops/check-config.mjs` antes de
 * actualizar, con la versión nueva y la anterior todavía andando. Una regla nueva del
 * arranque se agrega aquí, y así las dos la ven.
 */
import { loadConfig } from "@mixto/core";
import { assertDatabaseTransport } from "@mixto/db";
import { connectorInstallation, connectorNetworkPolicy } from "./connector-network";

/** Lanza `config_invalid` con lo que no vale, nombrando cada variable y sin repetir su valor. */
export function checkStartupConfig(env: Record<string, string | undefined>) {
  const config = loadConfig(env);
  // La clave de la base viaja en cada conexión: hacia otra máquina, cifrada y verificada, en los
  // dos modos (ADR 0120).
  assertDatabaseTransport(config);
  // La regla de destinos de los conectores se arma ya: un rango que no se lee detiene el arranque.
  const network = connectorNetworkPolicy(config);
  // Y la lista de los servicios de la propia instalación (ADR 0121): una entrada que no se lee, o
  // una base que el conductor no sabe abrir, también. Sus nombres se resuelven al usarla.
  const installation = connectorInstallation(config);
  return { config, network, installation };
}

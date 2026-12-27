/**
 * Cómo se engancha la compuerta de conexiones (ADR 0086) a la configuración de Vitest de un
 * paquete: `test: { ...connectionGate({ default: 8, files: { ... } }) }`.
 *
 * Lo único que se declara es cuántas conexiones puede tener abiertas a la vez un archivo de pruebas
 * (su reserva), en la configuración del paquete y no dentro de los archivos. La conexión de la
 * propia reserva se suma sola.
 *
 * Este archivo lo carga Node directamente al leer la configuración de Vitest: sin imports
 * relativos y solo con sintaxis que Node entiende sin compilar.
 */
import { fileURLToPath } from "node:url";

export interface ConnectionGateSettings {
  /** Conexiones a la vez para un archivo que no está en `files`. */
  readonly default: number;
  /** Las de los archivos que necesitan otra cosa, por su ruta desde la carpeta del paquete. */
  readonly files?: Readonly<Record<string, number>>;
}

/** Nombre de la variable de entorno por la que la configuración le llega al archivo de arranque. */
export const GATE_SETTINGS_ENV = "MIXTO_TEST_CONNECTIONS";

export function connectionGate(settings: ConnectionGateSettings): {
  setupFiles: string[];
  env: Record<string, string>;
} {
  return {
    setupFiles: [fileURLToPath(new URL("./test-gate-setup.ts", import.meta.url))],
    env: {
      [GATE_SETTINGS_ENV]: JSON.stringify({
        default: settings.default,
        files: settings.files ?? {},
      }),
    },
  };
}

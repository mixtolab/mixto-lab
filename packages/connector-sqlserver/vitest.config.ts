import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Cada archivo crea una base y cuentas en el servidor: de a pocos a la vez.
    maxWorkers: 2,
    // Crear bases y cuentas en el servidor toma segundos, y más con la máquina cargada.
    hookTimeout: 120_000,
    testTimeout: 60_000,
  },
});

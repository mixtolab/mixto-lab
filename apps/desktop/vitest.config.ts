import { defineConfig } from "vitest/config";

export default defineConfig({
  // `src-tauri` keeps the built server inside, and nothing of it is a test of this package.
  test: { environment: "node", include: ["{runtime,scripts}/**/*.test.mjs"] },
});

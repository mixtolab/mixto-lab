import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  // `scripts/generate-migration.mjs` (ADR 0062) genera sobre una copia y por eso cambia la carpeta
  // con esta variable. Sin ella, la carpeta de las migraciones.
  out: process.env.MIXTO_MIGRATIONS_OUT ?? "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});

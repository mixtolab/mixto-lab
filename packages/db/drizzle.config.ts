import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  // `scripts/generate-migration.mjs` (ADR 0062) generates on a copy and so changes the folder with
  // this variable. Without it, the migrations folder.
  out: process.env.MIXTO_MIGRATIONS_OUT ?? "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});

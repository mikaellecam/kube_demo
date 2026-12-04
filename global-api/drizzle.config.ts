// Register TS path aliases (@common/*, @modules/*) before drizzle-kit loads the schema.
import "tsconfig-paths/register";
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/common/database/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
});

import { defineConfig } from "vitest/config";
import path from "path";

// Mirrors the "@/*" path alias from tsconfig.json so tests can import modules
// that use it (e.g. model/prompts/core.ts -> "@/public/codes/me.json").
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, ".") } },
});

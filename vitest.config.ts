import { configDefaults, defineConfig } from "vitest/config";
import path from "path";

// Mirrors the "@/*" path alias from tsconfig.json so tests can import modules
// that use it (e.g. "@/utils/workspace").
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, ".") } },
  // Claude Code worktrees under .claude/ hold other checkouts with their own copy of the tests.
  test: { exclude: [...configDefaults.exclude, ".claude/**"] },
});
